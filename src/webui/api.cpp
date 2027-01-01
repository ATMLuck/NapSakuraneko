#include "webui/server.hpp"
#include "runtime/service.hpp"
#include "runtime/worker.hpp"

namespace ns::web {
using io::awaitable;
namespace {
bool fields(const Json& j, std::initializer_list<const char*> names) {
    if (!j.is_object() || j.size()!=names.size()) return false;
    for (auto name : names) if (!j.contains(name) || !j.at(name).is_string()) return false;
    return true;
}
struct Form {
    Json values;
    ~Form() {
        for (auto& value : values) if (value.is_string()) wipe(value.get_ref<std::string&>());
    }
};
} // namespace

Reply Server::state(const std::string& token) {
    auto csrf = sessions_.csrf(token);
    return json({{"initialized",admin_.has_value()},{"authenticated",!csrf.empty()},
                 {"username",csrf.empty() ? "" : admin_->username},{"csrfToken",csrf}});
}

awaitable<Reply> Server::route(const Request& req) {
    if (draining_) co_return error(503,"unavailable");
    const bool get = req.method=="GET", post = req.method=="POST";
    const auto& path = req.path;
    if (path=="/healthz") {
        if (!get) co_return error(405,"method_not_allowed");
        co_return json({{"live",!stopping_}});
    }
    if (path.find_first_of("?#")!=path.npos) co_return error(400,"invalid_path");
    if (path!="/api" && !path.starts_with("/api/")) {
        if (!get && req.method!="HEAD") co_return error(405,"method_not_allowed");
        co_return co_await on_worker(files_,[&]{return static_file(config_.static_dir,path);});
    }
    if (get && path=="/api/v1/auth/state") co_return state(req.token);
    const bool setup = path=="/api/v1/auth/setup", login = path=="/api/v1/auth/login";
    if (!post || (!setup && !login)) {
        const auto csrf = sessions_.csrf(req.token);
        if (csrf.empty()) co_return error(401,"unauthorized");
        if (post && !equal(csrf,req.csrf)) co_return error(403,"csrf");
    }
    if (get) {
        if (path=="/api/v1/updates") {
            if (!req.body.empty()) co_return error(400,"invalid_request");
            auto out = co_await updates_.check();
            if (sessions_.csrf(req.token).empty()) co_return error(401,"unauthorized");
            co_return json(out);
        }
        if (path=="/api/v1/logs")
            co_return json({{"controlEnabled",service_.control_enabled()},{"entries",service_.log().entries()}});
        if (path=="/api/v1/config") co_return json(settings_.view());
        if (path=="/api/v1/status" || path=="/api/v1/doctor") {
            auto snapshot = co_await service_.manage(path.ends_with("doctor") ? "doctor" : "status");
            if (path.ends_with("status")) {
                snapshot["boundUin"] = service_.account();
                snapshot["accountLocked"] = service_.locked();
            }
            co_return json(snapshot);
        }
        if (path=="/api/v1/qq/login/qr") co_return co_await qr();
        co_return error(404,"not_found");
    }
    if (!post) co_return error(405,"method_not_allowed");
    if (setup && admin_) co_return error(403,"already_initialized");
    if (!req.json) co_return error(415,"json_required");
    Form form;
    try { form.values = ob::parse(req.body); }
    catch (...) { co_return error(400,"invalid_request"); }
    wipe(req.body);
    auto& input = form.values;
    if (!input.is_object()) co_return error(400,"invalid_request");
    if (setup || login || path=="/api/v1/auth/password" || path=="/api/v1/qq/unbind" ||
        path=="/api/v1/config/save" || path=="/api/v1/service/restart" || path=="/api/v1/service/shutdown")
        co_return co_await credential(req,input);
    if (!input.empty()) co_return error(400,"invalid_request");
    if (path=="/api/v1/auth/logout") {
        sessions_.revoke(req.token);
        auto out = state("");
        out.cookie = "";
        co_return out;
    }
    const bool refresh = path=="/api/v1/qq/login/refresh";
    if (refresh || path=="/api/v1/qq/login/continue") {
        const auto out = co_await service_.manage(refresh ? "refresh-login" : "continue-login");
        if (out.value("error","")=="outcome_unknown") co_return error(504,"outcome_unknown");
        if (out.contains("error")) co_return error(409,"login_unavailable");
        co_return json(out);
    }
    co_return error(404,"not_found");
}

awaitable<Reply> Server::credential(const Request& req, Json& input) {
    const bool setup = req.path.ends_with("/setup"), login = req.path.ends_with("/login");
    const bool change = req.path.ends_with("/password");
    const bool save = req.path=="/api/v1/config/save";
    const bool control = req.path.starts_with("/api/v1/service/");
    if (control && !service_.control_enabled()) co_return error(403,"control_disabled");
    if (save && !settings_.editable()) co_return error(403,"config_readonly");
    if (!admin_ && !setup) co_return error(409,"setup_required");
    const int retry = attempts_.retry_after(req.ip);
    if (retry) {
        auto out = error(429,"rate_limited");
        out.retry = retry;
        co_return out;
    }
    if (busy_) co_return error(409,"busy");
    const auto valid = save ? input.size()==4 && input.contains("settings") &&
        input.contains("password") && input.at("password").is_string() &&
        input.contains("revision") && input.at("revision").is_string() &&
        input.contains("token") && input.at("token").is_string() :
        setup ? fields(input,{"username","password","setupCode"}) :
        login ? fields(input,{"username","password"}) :
        change ? fields(input,{"currentPassword","newPassword"}) : fields(input,{"password"});
    if (!valid) co_return error(400,"invalid_request");
    const auto& name = (setup || login) ? input.at("username").get_ref<const std::string&>() : admin_->username;
    const auto& pass = input.at(change ? "currentPassword" : "password").get_ref<const std::string&>();
    const auto& next = change ? input.at("newPassword").get_ref<const std::string&>() : pass;
    if (!valid_username(name) || pass.size()>256 || pass.find('\0')!=pass.npos ||
        ((setup || change) && !valid_password(next)))
        co_return error(400,"invalid_credentials_format");
    // Never clear a new account that finished binding during password verification.
    const auto target = service_.account();
    busy_ = true;
    struct Release { bool& flag; ~Release(){flag=false;} } release{busy_};
    // Only one password operation can be pending, including its database commit.
    bool ok;
    if (setup) ok = equal(setup_,input.at("setupCode").get_ref<const std::string&>());
    else ok = co_await on_worker(crypto_,[&]{return verify(*admin_,pass) && name==admin_->username;});
    if (!ok) {
        attempts_.failed(req.ip);
        service_.log().warn("WebUI","管理员凭据核验失败");
        co_return error(403,"invalid_credentials");
    }
    attempts_.succeeded(req.ip);
    if (setup || change) {
        auto updated = co_await on_worker(crypto_,[&]{return derive(name,next);});
        if (change && sessions_.csrf(req.token).empty()) co_return error(401,"unauthorized");
        co_await service_.save_admin(updated,setup);
        admin_ = std::move(updated);
        wipe(setup_);
        sessions_.clear();
        if (setup) service_.log().info("WebUI","管理员初始化完成");
        else service_.log().info("WebUI","管理员密码已更新");
        if (change) {
            auto out = state("");
            out.cookie = "";
            co_return out;
        }
    }
    if (setup || login) {
        if (login) service_.log().info("WebUI","管理员已登录");
        sessions_.revoke(req.token);
        const auto token = sessions_.issue();
        auto out = state(token);
        out.cookie = token;
        co_return out;
    }
    if (sessions_.csrf(req.token).empty()) co_return error(401,"unauthorized");
    if (target!=service_.account()) co_return error(409,"binding_changed");
    if (control) {
        const bool restart = req.path.ends_with("/restart");
        auto out = json({{"accepted",true},{"action",restart ? "restart" : "shutdown"}});
        out.code = 202;
        out.control = restart ? Control::Restart : Control::Shutdown;
        if (!service_.prepare_stop()) co_return error(409,"busy");
        draining_ = true;
        if (restart) service_.log().info("Core","已接受管理员重启请求");
        else service_.log().info("Core","已接受管理员关机请求");
        co_return out;
    }
    if (save) {
        if (input.at("revision")!=settings_.revision()) co_return error(409,"config_changed");
        auto candidate = settings_;
        const auto& token = input.at("token").get_ref<const std::string&>();
        const bool saved = co_await on_worker(files_,[&] {
            return candidate.save(input.at("settings"),token,target);
        });
        if (!saved) co_return error(400,"invalid_config");
        settings_ = std::move(candidate);
        service_.log().info("WebUI","运行配置已保存");
        co_return json(settings_.view());
    }
    const auto reason = co_await service_.unbind();
    if (!reason.empty()) co_return error(reason=="account_locked" ? 403 : 409,reason.c_str());
    wipe(cached_);
    co_return json({{"boundUin",""},{"accountLocked",false}});
}
} // namespace ns::web
