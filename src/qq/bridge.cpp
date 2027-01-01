#include "qq/bridge.hpp"
#include "runtime/log.hpp"
#include "onebot11/codec.hpp"
#include <boost/asio.hpp>
#include <sys/socket.h>
#include <unistd.h>

namespace ns {
namespace io = boost::asio;
using namespace std::chrono;
using io::awaitable;
using io::use_awaitable;
namespace {
void check(bool ok) {
    if (!ok) throw std::invalid_argument("invalid client packet");
}
std::string uin(const Json& j) {
    auto value = j.get<std::string>();
    number(value);
    return value;
}
void close(io::local::stream_protocol::socket& socket) {
    boost::system::error_code ignored;
    socket.close(ignored);
}
} // namespace

Bridge::Bridge(io::io_context& io, const Config& config, const std::string& path, RuntimeLog& log)
    : io_(io), log_(log), server_(io, Local::endpoint(path)), write_deadline_(io), self_(config.self),
      managed_(config.web.enable), trial_(config.trial), access_(config.access) {}

Json Bridge::scope() const {
    if (self_.empty()) return {{"account",""},{"pending",true}};
    return {{"account",self_},{"allowAllPrivate",access_->all_private},
            {"allowAllGroups",access_->all_groups},{"privateUins",access_->users},{"groupUins",access_->groups}};
}

bool Bridge::begin_reset() {
    if (binding_ || resetting_ || writing_ || !pending_.empty() ||
        (socket_ && session_.empty())) return false;
    resetting_ = true;
    ++page_;
    state_ = "resetting";
    detail_.clear();
    offline(true);
    return true;
}

awaitable<void> Bridge::finish_reset() {
    // Do not let queued reports from the old desktop rebind an empty database.
    require_login_ = true;
    auto old = socket_;
    if (old && old->is_open()) {
        const auto bytes = frame({{"v",1},{"kind","reset"},{"session",session_}});
        write_deadline_.expires_after(2s);
        write_deadline_.async_wait([old](auto ec){ if (!ec) close(*old); });
        boost::system::error_code ec;
        co_await io::async_write(*old,io::buffer(bytes),io::redirect_error(use_awaitable,ec));
        write_deadline_.cancel();
        close(*old);
    }
    state_ = "disconnected";
    resetting_ = false;
}

bool Bridge::login_ready(std::string_view command) const {
    if (state_ != "login" || !socket_ || !socket_->is_open()) return false;
    if (command == "login") return detail_ == "qr_ready" && supports("session.qr");
    if (command == "refresh-login") return detail_ == "qr_expired" && supports("session.refresh");
    return command == "continue-login" && detail_ == "quick_login" && supports("session.continue");
}

Json Bridge::status() const {
    auto age = last_report_ == Deadline{} ? -1 :
        duration_cast<milliseconds>(steady_clock::now()-last_report_).count();
    return {{"bridge",socket_ && socket_->is_open() && !session_.empty()},{"state",state_},{"detail",detail_},
            {"online",online_},{"identity",online_ ? "matched" : state_ == "mismatch" ? "mismatch" :
                                          self_.empty() ? "unbound" : "unverified"},
            {"qrReady",login_ready("login")},{"canContinue",login_ready("continue-login")},
            {"canRefresh",login_ready("refresh-login")},{"lastReportAgeMs",age},
            {"qqEpoch",epoch_},{"bridgeGeneration",connections_},{"qqDisconnects",losses_},
            {"qqRecoveries",logins_ ? logins_-1 : 0},{"lastOfflineReason",last_loss_},
            {"clientVersion",client_build_},{"msfState",msf_}};
}

Json Bridge::capabilities() const {
    Json caps = Json::object();
    for (auto name : {"session.status","session.qr","session.continue","session.refresh","session.info","message.receive",
                      "message.send","message.recalled","message.recall","member.get","user.get",
                      "mention.receive","mention.send","reply.receive","reply.send","image.receive","image.send"})
        caps[name] = socket_ && socket_->is_open() && !session_.empty() && supports(name) &&
                     (online_ || std::string_view(name).starts_with("session."));
    return caps;
}

void Bridge::start() {
    io::co_spawn(io_, accept(), [this](std::exception_ptr e) { if (e && server_.is_open()) io_.stop(); });
}
void Bridge::stop() {
    server_.close();
    if (socket_) close(*socket_);
    offline();
}
void Bridge::offline(bool mismatch) {
    if (online_) {
        ++epoch_;
        ++losses_;
        last_loss_ = detail_.empty() ? state_ : detail_;
    }
    online_ = false;
    for (auto& [_, p] : pending_) p->timer.cancel();
    pending_.clear();
    queue_.clear();
    if (writing_) close(*socket_);
    write_deadline_.cancel();
    changed(mismatch, {});
}

awaitable<void> Bridge::accept() {
    for (;;) {
        auto s = std::make_shared<Socket>(io_);
        co_await server_.async_accept(*s, use_awaitable);
        ucred peer{};
        socklen_t size = sizeof(peer);
        if (socket_ || resetting_ || getsockopt(s->native_handle(), SOL_SOCKET, SO_PEERCRED, &peer, &size) ||
            peer.uid != geteuid()) continue;
        socket_ = s;
        login_seen_ = false;
        candidate_.clear();
        session_.clear();
        capabilities_.clear();
        last_report_ = {};
        msf_ = -1;
        client_build_.clear();
        seq_ = 0;
        io::co_spawn(io_, read(s), [this, s](std::exception_ptr) {
            if (server_.is_open() && !resetting_) log_.warn("QQ","客户端桥接已断开");
            binding_ = false;
            close(*s);
            if (state_ != "mismatch") state_ = "disconnected";
            ++page_;
            detail_.clear();
            msf_ = -1;
            offline();
            socket_.reset();
            writing_ = false;
        });
    }
}

awaitable<void> Bridge::read(std::shared_ptr<Socket> s) {
    io::steady_timer timeout(io_);
    for (;;) {
        // Other traffic must not keep an obsolete login alive indefinitely.
        timeout.expires_at(last_report_ == Deadline{} ? steady_clock::now() + 5s : last_report_ + 35s);
        timeout.async_wait([this,s](auto ec) {
            if (!ec && socket_ == s) {
                state_ = "unavailable";
                detail_ = "status_timeout";
                offline();
                close(*s);
            }
        });
        Header header;
        co_await io::async_read(*s, io::buffer(header), use_awaitable);
        std::string body(length(header), '\0');
        co_await io::async_read(*s, io::buffer(body), use_awaitable);
        if (!s->is_open()) co_return;
        if (resetting_) continue;
        const auto j = ob::parse(body);
        check(j.at("v") == 1);
        if (session_.empty()) {
            const auto& caps = j.at("capabilities");
            const auto build = j.value("bridgeBuild","");
            check(j.at("kind") == "hello" && caps.is_array() && caps.size() <= 32 &&
                  build != "stage-a" && (build == "stage-c") == trial_.has_value() &&
                  (build == "stage-d") == access_.has_value());
            for (const auto& cap : caps) capabilities_.insert(cap.get<std::string>());
            check(supports("session.status"));
            const auto version = j.value("clientBuild","");
            if (version.size() <= 32 && std::count(version.begin(),version.end(),'.') >= 2 &&
                version.find_first_not_of("0123456789.-") == version.npos) client_build_ = version;
            ++connections_;
            log_.info("QQ","客户端桥接已连接");
            state_ = "starting";
            last_report_ = steady_clock::now();
            session_ = nonce();
            Json reply{{"v",1},{"kind","welcome"},{"session",session_}};
            if (trial_) reply["trial"] = {{"account",self_},{"private",trial_->direct},{"group",trial_->group}};
            if (access_) reply["access"] = scope();
            auto welcome = frame(reply);
            binding_ = true;
            co_await io::async_write(*s, io::buffer(welcome), use_awaitable);
            binding_ = false;
        } else {
            const auto old_state = state_, old_detail = detail_;
            packet(j);
            if (old_state!=state_ || old_detail!=detail_) {
                if (state_=="online" && old_state!=state_) log_.info("QQ","QQ 已在线，身份核验通过");
                else if (state_=="mismatch" && old_state!=state_) log_.error("QQ","登录身份不匹配，已停止收发");
                else if (state_=="offline") log_.warn("QQ","QQ 已离线");
                else if (state_=="unavailable") log_.warn("QQ","客户端会话暂不可用");
                else if (state_=="login") {
                    if (detail_=="qr_ready") log_.info("QQ","等待扫码登录");
                    else if (detail_=="qr_expired") log_.warn("QQ","登录二维码已过期");
                    else if (detail_=="quick_login") log_.info("QQ","可使用已保存的账号快速登录");
                    else if (detail_=="confirm_phone") log_.info("QQ","等待手机确认登录");
                    else log_.info("QQ","等待登录");
                }
            }
            if (!candidate_.empty()) {
                binding_ = true;
                co_await bind_account(candidate_);
                require_login_ = false;
                candidate_.clear();
                if (!s->is_open()) co_return;
                // No subscriptions until the database transaction has committed.
                const auto bytes = frame({{"v",1},{"kind","bound"},{"session",session_},{"access",scope()}});
                co_await io::async_write(*s, io::buffer(bytes),use_awaitable);
                binding_ = false;
            }
        }
    }
}

void Bridge::packet(const Json& j) {
    check(j.at("session") == session_);
    if (j.at("kind") == "result") {
        auto it = pending_.find(j.at("id").get<std::string>());
        if (it == pending_.end()) return; // completed, timed out or cancelled
        auto& p = *it->second;
        if (!p.delivered || p.result || steady_clock::now() >= p.timer.expiry()) return;
        auto& outcome = j.at("outcome");
        if (outcome == "confirmed" && j.contains("data") && j.at("data").is_object()) {
            p.result = Result{Error::Ok, j.at("data")};
            if (p.quick_login) login_seen_ = true;
        } else {
            p.result = Result{outcome == "rejected" ? Error::Unsupported : Error::Uncertain, {}};
            if (outcome == "unknown" && j.contains("reason")) {
                for (auto label : {"native_pending", "native_error", "echo_missing", "echo_pending",
                                   "echo_mismatch", "echo_invalid_time"}) {
                    if (j.at("reason") == label) p.result->data = {{"reason",label}};
                }
            }
        }
        p.timer.cancel();
        return;
    }
    check(j.at("kind") == "event" && j.at("seq").is_number_unsigned() && j.at("seq") == ++seq_);
    const auto& name = j.at("name");
    const auto& data = j.at("data");
    if (name == "session.status") {
        // Allow only known labels into the local status output.
        last_report_ = steady_clock::now();
        msf_ = -1;
        if (data.contains("msf") && data.at("msf").is_number_integer() &&
            data.at("msf") >= 0 && data.at("msf") <= 16) msf_ = data.at("msf").get<int>();
        const auto previous = detail_;
        detail_.clear();
        for (auto label : {"quick_login","qr_ready","qr_expired","waiting_for_qr","confirm_phone",
                           "network_down","msf_offline","msf_unavailable","logged_out","kicked","login_failed",
                           "main_window","identity_missing","session_missing","listener_missing","send_missing",
                           "mention_unresolved","member_uid_missing","member_lookup_failed","member_not_found",
                           "member_name_missing","member_identity_mismatch","source_missing","source_invalid","recall_unconfirmed",
                           "send_unconfirmed","echo_mismatch","reply_unparsed","image_invalid","image_missing",
                           "image_download","image_path","image_copy","image_upload","image_echo"}) {
            if (data.value("detail","") == label) detail_ = label;
        }
        if (previous != detail_ || data.at("state") != state_) ++page_;
        if (data.at("state") != "online") {
            state_ = data.at("state") == "login" ? "login" :
                     data.at("state") == "offline" ? "offline" :
                     data.at("state") == "starting" ? "starting" : "unavailable";
            if (state_ == "login" && detail_=="qr_ready") login_seen_ = true;
            if (online_) offline();
            else if (network_down() && previous != detail_) changed(false,{});
            return;
        }
        if (self_.empty() && data.value("pending",false) && data.contains("uin") && msf_==1 &&
            (!require_login_ || login_seen_)) {
            const auto id = uin(data.at("uin"));
            if (access_ && !access_->users.contains(id)) {
                state_ = "starting";
                detail_.clear();
                // A final login result may still be in flight. Wait for the next
                // report rather than interleaving bound with the request writer.
                if (!writing_ && pending_.empty()) candidate_ = id;
                return;
            }
        }
        if (self_.empty() || !data.contains("uin") || data.at("uin") != self_) {
            state_ = "mismatch";
            offline(true);
            if (!managed_) close(*socket_);
            return;
        }
        if (data.value("pending",false)) return;
        if (access_) {
            for (auto cap : {"member.get","mention.send","reply.send","message.recall","image.send","image.receive"}) {
                if (data.contains("features") && data.at("features").value(cap,false)) capabilities_.insert(cap);
                else capabilities_.erase(cap);
            }
        }
        if (!online_) { ++epoch_; ++logins_; }
        state_ = "online";
        online_ = true;
        changed(false, data.value("nickname", ""));
    } else if (online_ && (name == "message.receive" || name == "message.recalled")) {
        check(supports(name.get<std::string>()));
        incoming(data, name == "message.recalled");
    }
}

awaitable<Result> Bridge::call(const std::string& id, const std::string& name, const Json& data,
                               Deadline end, std::function<bool()> valid, bool& delivered) {
    if ((!online_ && name != "session.qr" && name != "session.continue" && name != "session.refresh") ||
        !valid()) co_return Result{};
    Json packet{{"v",1},{"kind","request"},{"name",name},{"session",session_},{"id",id},{"data",data}};
    auto p = std::make_shared<Pending>(Pending{io::steady_timer(io_, end), std::move(valid), delivered,
                                               std::move(packet), {}, {}, name=="session.continue"});
    check(pending_.emplace(id, p).second);
    queue_.push_back(p);
    write_next();
    boost::system::error_code ec;
    co_await p->timer.async_wait(io::redirect_error(use_awaitable, ec));
    pending_.erase(id);
    std::erase(queue_, p);
    if (p->result) co_return std::move(*p->result);
    co_return Result{delivered ? Error::Uncertain : ec ? Error::Unavailable : Error::Busy, {}};
}

void Bridge::write_next() {
    while (!writing_ && !queue_.empty()) {
        auto p = queue_.front();
        queue_.pop_front();
        auto left = duration_cast<milliseconds>(p->timer.expiry() - steady_clock::now()).count();
        if (!p->valid() || left <= 0) {
            p->result = Result{Error::Busy, {}};
            p->timer.expires_at(steady_clock::now());
            continue;
        }
        try {
            p->packet["timeoutMs"] = left;
            if (access_ && p->packet.at("name") == "message.send") {
                // Both ends run on the same host. Retain the steady timer as
                // authoritative and also bound time spent in transit/preflight.
                p->packet["deadlineUnixMs"] =
                    duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count() + left;
            }
            p->bytes = frame(p->packet);
            p->packet = nullptr;
        } catch (const std::invalid_argument&) {
            p->result = Result{Error::Invalid, {}};
            p->timer.expires_at(steady_clock::now());
            continue;
        }
        write_deadline_.expires_at(std::min(p->timer.expiry(), steady_clock::now() + 3s));
        write_deadline_.async_wait([s = socket_](auto ec) { if (!ec) close(*s); });
        writing_ = p->delivered = true;
        io::async_write(*socket_, io::buffer(p->bytes), [this, p, s = socket_](auto ec, auto) {
            if (socket_ != s) return;
            write_deadline_.cancel();
            writing_ = false;
            if (ec) close(*s);
            else write_next();
        });
    }
}

Message incoming_message(const Json& data, const std::string& self, bool recall) {
    auto& peer = data.at("peer");
    check(peer.at("kind") == "group" || peer.at("kind") == "private");
    Message msg;
    msg.peer = {peer.at("kind") == "group" ? Channel::Group : Channel::Private,
                uin(peer.at("targetUin")), peer.value("nativePeerId","")};
    msg.native_id = data.at("nativeId").get<std::string>();
    check(!msg.native_id.empty() && msg.native_id.size() <= 256);
    if (recall) {
        if (data.contains("senderUin") && data["senderUin"].is_string()) {
            try { msg.sender.uin = uin(data.at("senderUin")); }
            catch (const std::invalid_argument&) {} // A bad optional identity must not retain a snapshot.
        }
        return msg;
    }
    msg.sender = {uin(data.at("senderUin")), data.value("nickname",""), data.value("card",""), data.value("role","")};
    check(msg.peer.group() || msg.sender.uin == self || msg.sender.uin == msg.peer.uin);
    const auto& time = data.at("time");
    msg.time = number(time.is_string() ? time.get<std::string>() : time.dump());
    msg.sequence = data.value("sequence","");
    check(msg.sequence.size() <= 32);
    const auto& parts = data.at("segments");
    check(parts.is_array() && !parts.empty() && parts.size() <= 1024);
    unsigned images = 0;
    for (const auto& s : parts) {
        const auto& kind = s.at("kind");
        if (kind == "text") msg.segments.push_back({Segment::Text, s.at("text").get<std::string>()});
        else if (kind == "image") {
            auto id = s.at("elementId").get<std::string>();
            check(++images <= 9 && !id.empty() && id.size() <= 20 &&
                  id.find_first_not_of("0123456789") == std::string::npos && id.front() != '0');
            const auto& size = s.at("bytes");
            check(size.is_number_unsigned() && size > 0 && size <= 67108864);
            msg.segments.push_back({Segment::Image,std::move(id),size.get<std::size_t>()});
        }
        else if (kind == "mention" && msg.peer.group()) msg.segments.push_back({Segment::Mention, uin(s.at("uin"))});
        else if (kind == "reply" && msg.segments.empty()) {
            msg.segments.push_back({Segment::Reply, s.at("nativeId").get<std::string>()});
            msg.reply_sequence = s.value("sequence","");
            check(msg.reply_sequence.size() <= 32);
            if (s.contains("time")) msg.reply_time = number(s.at("time").get<std::string>());
        }
        else throw std::invalid_argument("unsupported segment");
    }
    return msg;
}

Json send_data(const Command& cmd, const std::string& reply_native) {
    Json parts = Json::array();
    for (const auto& s : cmd.segments) {
        if (s.kind == Segment::Text) parts.push_back({{"kind","text"},{"text",s.value}});
        if (s.kind == Segment::Mention) parts.push_back({{"kind","mention"},{"uin",s.value}});
        if (s.kind == Segment::Reply) parts.push_back({{"kind","reply"},{"nativeId",reply_native}});
        if (s.kind == Segment::Image) parts.push_back({{"kind","image"}});
    }
    return {{"peer",{{"kind",cmd.peer.group() ? "group" : "private"},{"targetUin",cmd.peer.uin}}},{"segments",parts}};
}
} // namespace ns
