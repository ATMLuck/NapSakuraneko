#include "runtime/config.hpp"
#include "onebot11/codec.hpp"
#include <boost/url.hpp>
#include <cstdlib>
#include <algorithm>
#include <fstream>
#include <set>

namespace ns {
namespace {
using ob::Json;
void check(bool ok) {
    if (!ok) throw std::invalid_argument("invalid configuration");
}
std::string read(const std::string& path, std::size_t limit) {
    check(!path.empty() && path.find('\0') == path.npos);
    std::ifstream file(path, std::ios::binary);
    std::string data(limit + 1, '\0');
    file.read(data.data(), static_cast<std::streamsize>(data.size()));
    check(file.eof() && !file.bad() && file.gcount() > 0);
    data.resize(static_cast<std::size_t>(file.gcount()));
    return data;
}
int setting(const Json& obj, const char* key, int fallback, int min, int max) {
    if (!obj.contains(key)) return fallback;
    const auto& j = obj.at(key);
    check(j.is_number_integer() && j >= min && j <= max);
    return j.get<int>();
}
void fields(const Json& obj, std::initializer_list<std::string_view> allowed) {
    check(obj.is_object());
    for (auto& [k,v] : obj.items()) check(std::find(allowed.begin(), allowed.end(), k) != allowed.end());
}
std::set<std::string> targets(const Json& j, const char* key, bool all) {
    std::set<std::string> result;
    if (!j.contains(key)) return result;
    const auto& list = j.at(key);
    check(list.is_array() && (!all || list.empty()));
    for (const auto& item : list) {
        auto value = item.get<std::string>();
        number(value);
        check(result.insert(std::move(value)).second);
    }
    return result;
}
} // namespace

Endpoint::Endpoint(const std::string& url) {
    const auto parsed = boost::urls::parse_uri(url);
    check(parsed.has_value());
    const auto& u = *parsed;
    tls = u.scheme() == "wss";
    check((tls || u.scheme() == "ws") && !u.host().empty() && !u.has_userinfo() &&
          !u.has_fragment() && !u.has_query() && !u.encoded_path().empty() &&
          (!u.has_port() || u.port_number() > 0) && u.encoded_host().find('%') == std::string_view::npos);
    host = u.host_address();
    authority = u.encoded_authority();
    port = u.has_port() ? std::string(u.port()) : tls ? "443" : "80";
    path = u.encoded_path();
}

Config load_config(const std::string& file) {
    const auto j = ob::parse(read(file, 65536));
    fields(j, {"configVersion","account","network","storage","limits","trial","access"});
    check(setting(j, "configVersion", 0, 1, 1) == 1);
    fields(j.at("account"), {"expectedUin"});
    auto self = j.at("account").at("expectedUin").get<std::string>();
    number(self);
    fields(j.at("network"), {"websocketClients"});
    const auto& clients = j.at("network").at("websocketClients");
    check(clients.is_array());
    std::set<std::string> names;
    const Json* selected = nullptr;
    for (auto& c : clients) {
        fields(c, {"enable","name","url","messagePostFormat","reportSelfMessage","tokenFile","heartInterval",
                   "reconnectInterval","reconnectMaxInterval","verifyCertificate","debug"});
        auto name = c.at("name").get<std::string>();
        check(!name.empty() && names.insert(name).second);
        if (c.at("enable").get<bool>()) {
            check(!selected);
            selected = &c;
        }
    }
    check(selected != nullptr);
    const auto& w = *selected;
    check(w.value("messagePostFormat", "array") == "array" && !w.value("reportSelfMessage", false)
          && w.value("verifyCertificate", true) && !w.value("debug", false));
    auto token = read(w.at("tokenFile"), 4096);
    if (token.ends_with('\n')) token.pop_back();
    if (token.ends_with('\r')) token.pop_back();
    check(!token.empty() && std::all_of(token.begin(), token.end(), [](unsigned char c){ return c >= 33 && c <= 126; }));
    const auto& s = j.at("storage");
    fields(s, {"database","snapshotRetentionDays","mappingRetentionDays"});
    auto db = s.at("database").get<std::string>();
    check(db.starts_with('/') && db.find('\0') == db.npos);
    Config cfg{self, db, token, Endpoint(w.at("url")), {}};
    if (j.contains("access")) {
        check(!j.contains("trial"));
        const auto& a = j.at("access");
        fields(a, {"allowAllPrivate","allowAllGroups","privateUins","groupUins"});
        auto& rule = cfg.access.emplace();
        rule.all_private = a.value("allowAllPrivate", false);
        rule.all_groups = a.value("allowAllGroups", false);
        rule.users = targets(a, "privateUins", rule.all_private);
        rule.groups = targets(a, "groupUins", rule.all_groups);
        check(!rule.users.contains(self));
        const auto* setup = std::getenv("NS_CLIENT_SETUP");
        const std::string_view mode = setup ? setup : "file";
        rule.mention_only = mode == "mention";
        rule.features = mode == "features" || rule.mention_only;
        rule.images = mode == "images";
        rule.login_only = mode == "login";
        check(mode == "file" || mode == "interactive" || rule.features || rule.images || rule.login_only);
        rule.validation = mode != "file";
        if (rule.login_only) check(rule.empty());
        else if (rule.validation)
            check(!rule.all_private && !rule.all_groups && rule.users.size() == 1 && rule.groups.size() == 1);
    }
    if (auto* setup = std::getenv("NS_CLIENT_SETUP"); setup && std::string_view(setup) == "login")
        check(cfg.access.has_value());
    if (j.contains("trial")) {
        const auto& t = j.at("trial");
        fields(t, {"privateUin","groupUin"});
        Trial trial{t.at("privateUin").get<std::string>(), t.at("groupUin").get<std::string>()};
        number(trial.direct);
        number(trial.group);
        check(trial.direct != self);
        cfg.trial = std::move(trial);
    }
    cfg.heartbeat = setting(w, "heartInterval", cfg.heartbeat, 10, 3600000);
    cfg.retry = setting(w, "reconnectInterval", cfg.retry, 10, 3600000);
    cfg.retry_max = setting(w, "reconnectMaxInterval", cfg.retry_max, 10, 3600000);
    cfg.snapshots = setting(s, "snapshotRetentionDays", cfg.snapshots, 1, 36500);
    cfg.mappings = setting(s, "mappingRetentionDays", cfg.mappings, 1, 36500);
    check(cfg.retry <= cfg.retry_max && cfg.snapshots <= cfg.mappings);
    const auto l = j.value("limits", Json::object());
    fields(l, {"maxFrameBytes","maxImageBytes","queueItems","queueBytes","queryTimeoutMs","sendTimeoutMs","imageTimeoutMs"});
    auto& limit = cfg.limits;
    limit.frame = setting(l, "maxFrameBytes", 16777216, 1024, 67108864);
    limit.items = setting(l, "queueItems", 256, 4, 4096);
    limit.bytes = setting(l, "queueBytes", 33554432, 2048, 268435456);
    limit.query_ms = setting(l, "queryTimeoutMs", limit.query_ms, 10, 300000);
    limit.send_ms = setting(l, "sendTimeoutMs", limit.send_ms, 10, 300000);
    limit.image_ms = setting(l, "imageTimeoutMs", limit.image_ms, 10, 300000);
    limit.image_bytes = setting(l, "maxImageBytes", 8388608, 1, 67108864);
    check(limit.bytes >= limit.frame);
    return cfg;
}
} // namespace ns
