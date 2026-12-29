#include "qq/probe.hpp"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <stdexcept>
#include <sys/random.h>

namespace ns {
namespace {
void require(bool condition) {
    if (!condition) throw std::invalid_argument("invalid probe input");
}

bool uin(const std::string& value) {
    if (value.empty() || value[0] == '0') return false;
    std::int64_t id{};
    const auto end = value.data() + value.size();
    auto [pos, error] = std::from_chars(value.data(), end, id);
    return pos == end && error == std::errc{} && id > 0;
}

Channel channel(const std::string& value) {
    require(value == "private" || value == "group");
    return value == "private" ? Channel::Private : Channel::Group;
}

Json summary(const Target& target) {
    return {{"received", target.received}, {"timestamped", target.timestamp > 0}, {"send", target.outcome},
            {"nativeReceipt", target.outcome == "confirmed"}};
}
}

std::string nonce() {
    std::array<unsigned char, 16> bytes{};
    if (::getrandom(bytes.data(), bytes.size(), 0) != static_cast<ssize_t>(bytes.size()))
        throw std::runtime_error("random source unavailable");
    std::string out;
    constexpr std::string_view digits = "0123456789abcdef";
    for (auto b : bytes) {
        out += digits[b >> 4];
        out += digits[b & 15];
    }
    return out;
}

std::size_t length(Header h) {
    std::size_t n = 0;
    for (auto b : h) n = n * 256 + b;
    require(n > 0 && n <= max_frame);
    return n;
}

std::string frame(const Json& value) {
    require(value.is_object());
    auto body = value.dump();
    require(body.size() <= max_frame);
    std::string encoded(4, '\0');
    for (unsigned i = 0; i < 4; ++i)
        encoded[i] = static_cast<char>((body.size() >> (24 - 8 * i)) & 255);
    return encoded + body;
}

bool Probe::matched() const {
    return account_ && !self_.empty() && self_ == account_->expected;
}

Json Probe::welcome(const Json& hello) {
    require(!connected() && hello.at("kind") == "hello" && hello.at("v") == 1);
    const auto& capabilities = hello.at("capabilities");
    require(capabilities.is_array() && capabilities.size() <= 32);
    auto has = [&](std::string_view name) {
        return std::find(capabilities.begin(), capabilities.end(), name) != capabilities.end();
    };
    require(has("session.status"));
    announced_receive_ = has("message.receive");
    announced_send_ = has("message.send");
    announced_qr_ = has("session.qr");
    announced_continue_ = has("session.continue");
    client_ = hello.at("clientBuild").get<std::string>();
    require(!client_.empty() && client_.size() < 40 &&
            client_.find_first_not_of("0123456789.-") == std::string::npos);
    session_ = nonce();
    state_ = "starting";
    return {{"v", 1}, {"kind", "welcome"}, {"session", session_}};
}

void Probe::timeout() {
    subscribing_ = false;
    requesting_qr_ = false;
    if (pending_send_) account_->target(*pending_send_).outcome = "unknown";
    pending_send_.reset();
    pending_id_.clear();
}

void Probe::reset_routes() {
    subscribed_ = false;
    if (!account_) return;
    for (auto* t : {&account_->direct, &account_->group}) {
        t->last_id.clear();
        t->native_peer.clear();
        if (t->outcome == "idle") {
            t->timestamp = 0;
            t->received = 0;
        }
    }
}

void Probe::disconnected() {
    timeout();
    reset_routes();
    detail_.clear();
    qr_ = false;
    online_ = can_receive_ = can_send_ = false;
    session_.clear();
    self_.clear();
    seq_ = 0;
    state_ = "offline";
}

Json Probe::bind(const Json& cfg) {
    require(online_ && can_receive_ && !busy() && !account_);
    Account a;
    a.expected = cfg.at("expectedUin").get<std::string>();
    a.direct.uin = cfg.at("privateUin").get<std::string>();
    a.group.uin = cfg.at("groupUin").get<std::string>();
    require(uin(a.expected) && uin(a.direct.uin) && uin(a.group.uin));
    require(a.expected == self_ && a.direct.uin != self_);
    account_ = std::move(a);
    return status();
}

void Probe::event(const Json& packet) {
    require(connected() && packet.at("v") == 1 && packet.at("session") == session_);
    require(packet.at("kind") == "event" && packet.at("seq").is_number_unsigned());
    require(packet.at("seq").get<std::uint64_t>() == seq_ + 1);
    ++seq_;
    const auto& d = packet.at("data");
    const auto& name = packet.at("name");
    if (name == "session.status") {
        auto state = d.at("state").get<std::string>();
        require(state == "login" || state == "online" || state == "offline" ||
                state == "starting" || state == "unavailable");
        const auto who = state == "online" ? d.at("uin").get<std::string>() : "";
        require(state != "online" || uin(who));
        if (self_ != who || state != state_ || (can_receive_ && !d.value("receive", false))) {
            timeout();
            reset_routes();
        }
        const auto detail = d.value("detail", "");
        detail_ = "";
        for (auto code : {"qr_ready", "qr_expired", "confirm_phone", "waiting_for_qr", "quick_login",
                          "identity_missing", "session_missing", "listener_missing", "main_window"}) {
            if (detail == code) detail_ = code;
        }
        qr_ = state == "login" && announced_qr_ && detail_ == "qr_ready";
        self_ = who;
        state_ = state;
        online_ = state == "online";
        can_receive_ = online_ && announced_receive_ && d.value("receive", false);
        can_send_ = online_ && announced_send_ && d.value("send", false);
        return;
    }
    if (name == "session.heartbeat" || name == "session.qr") return;
    require(name == "message.receive");
    if (!active() || !subscribed_ || !can_receive_ || d.at("senderUin") == self_) return;
    const auto& peer = d.at("peer");
    const auto kind = channel(peer.at("kind").get<std::string>());
    auto& target = account_->target(kind);
    if (peer.at("targetUin") != target.uin) return;
    auto sender = d.at("senderUin").get<std::string>();
    if (!uin(sender) || (kind == Channel::Private && sender != target.uin)) return;
    const auto& parts = d.at("segments");
    if (!parts.is_array() || parts.size() != 1 || parts[0].at("kind") != "text" ||
        parts[0].at("text") != "NS-A") return;
    auto native = d.at("nativeId").get<std::string>();
    auto route = peer.at("nativePeerId").get<std::string>();
    require(!native.empty() && native != "0" && !route.empty() && route != "0");
    require(kind != Channel::Group || route == target.uin);
    require(native.size() <= 128 && route.size() <= 128);
    const auto& time = d.at("time");
    require(time.is_number_integer() && time > 0 && time < 100000000000LL);
    if (!target.last_id.empty() || target.outcome != "idle") return;
    target.timestamp = time.get<std::int64_t>();
    target.native_peer = route;
    target.last_id = native;
    ++target.received;
}

Json Probe::status() const {
    Json s = {{"bridge", connected()}, {"clientBuild", client_}, {"state", state_},
              {"identity", !account_ ? "unbound" : matched() ? "matched" :
                           online_ ? "mismatch" : "offline"},
              {"receive", can_receive_}, {"send", can_send_}, {"subscribed", subscribed_},
              {"qrReady", qr_}, {"detail", detail_}};
    if (account_) {
        s["private"] = summary(account_->direct);
        s["group"] = summary(account_->group);
    }
    return s;
}

Json Probe::request(const Json& command) {
    require(connected() && !busy());
    Json data = Json::object();
    std::string name;
    const auto id = nonce();
    if (command.at("cmd") == "login") {
        require(qr_);
        requesting_qr_ = true;
        name = "session.qr";
    } else if (command.at("cmd") == "continue-login") {
        require(announced_continue_ && state_ == "login" && detail_ == "quick_login");
        name = "session.continue";
    } else if (command.at("cmd") == "subscribe") {
        require(active() && can_receive_ && !subscribed_);
        subscribing_ = true;
        name = "message.subscribe";
        data = {{"account", self_}, {"private", account_->direct.uin}, {"group", account_->group.uin}};
    } else {
        require(command.at("cmd") == "send" && active() && subscribed_ && can_send_);
        auto kind = channel(command.at("channel").get<std::string>());
        auto& target = account_->target(kind);
        const auto now = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
        require(!target.last_id.empty() && target.outcome == "idle" &&
                target.timestamp <= now + 30 && target.timestamp >= now - 600);
        name = "message.send";
        data["account"] = self_;
        data["peer"] = {{"kind", command.at("channel")}, {"targetUin", target.uin},
                        {"nativePeerId", target.native_peer}};
        data["sourceId"] = target.last_id;
        data["segments"] = Json::array({{{"kind","text"}, {"text", kind == Channel::Private ?
            "NapSakuraneko 私聊测试" : "NapSakuraneko 群聊测试"}}});
        pending_send_ = kind;
        target.outcome = "dispatching";
    }
    pending_id_ = id;
    return {{"v", 1}, {"kind", "request"}, {"session", session_}, {"id", id},
            {"name", name}, {"timeoutMs", 15000}, {"data", data}};
}

Json Probe::result(const Json& packet) {
    require(connected() && packet.at("session") == session_ && packet.at("v") == 1 &&
            packet.at("kind") == "result");
    const std::string id = packet.at("id");
    if (id.empty() || id != pending_id_) return nullptr;
    const auto& data = packet.at("data");
    require(data.is_object());
    std::string outcome = packet.at("outcome");
    require(outcome == "rejected" || outcome == "unknown" || outcome == "confirmed");
    Json reply = {{"outcome", outcome}};
    if (pending_send_) {
        auto& target = account_->target(*pending_send_);
        if (outcome == "confirmed") {
            auto ack = data.at("nativeId").get<std::string>();
            require(!ack.empty() && ack != "0" && ack != target.last_id && data.at("selfEcho") == true);
        }
        target.outcome = outcome;
        pending_send_.reset();
    } else if (subscribing_) {
        subscribed_ = outcome == "confirmed" && active() && can_receive_;
        subscribing_ = false;
    } else if (outcome == "confirmed" && requesting_qr_) {
        require(qr_ && data.at("png").is_string());
        reply["png"] = data.at("png");
    }
    requesting_qr_ = false;
    pending_id_.clear();
    return reply;
}
} // namespace ns
