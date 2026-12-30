#include "onebot11/codec.hpp"

#include <algorithm>
#include <limits>
#include <set>

namespace ns::ob {
namespace {
void check(bool ok) {
    if (!ok) throw std::invalid_argument("invalid OneBot frame");
}

std::string id(const Json& j) {
    check(j.is_string() || j.is_number_integer());
    auto s = j.is_string() ? j.get<std::string>() : j.dump();
    number(s);
    return s;
}
MessageId short_id(const Json& j) {
    auto n = number(id(j));
    check(n <= std::numeric_limits<MessageId>::max());
    return static_cast<MessageId>(n);
}

// Only scan already validated JSON. Keep the exact top-level echo token even
// for nested objects containing numbers outside the native integer range.
std::string echo_token(std::string_view frame) {
    int depth = 0;
    auto start = frame.npos;
    for (std::size_t i = 0; i < frame.size(); ++i) {
        const char c = frame[i];
        if (c == '"') {
            auto begin = i++;
            while (frame[i] != '"') {
                if (frame[i] == '\\') ++i;
                ++i;
            }
            if (depth == 1 && start == frame.npos) {
                auto colon = frame.find_first_not_of(" \r\n\t", i + 1);
                if (colon != frame.npos && frame[colon] == ':' &&
                    Json::parse(frame.substr(begin, i - begin + 1)) == "echo")
                    start = frame.find_first_not_of(" \r\n\t", colon + 1);
            }
        } else if (depth == 1 && (c == ',' || c == '}') && start != frame.npos) {
            return std::string(frame.substr(start, frame.find_last_not_of(" \r\n\t", i - 1) + 1 - start));
        } else if (c == '{' || c == '[') ++depth;
        else if (c == '}' || c == ']') --depth;
    }
    return {};
}

std::string unescape(std::string_view s, bool parameter) {
    std::string out;
    while (!s.empty()) {
        if (s.starts_with("&amp;")) out += '&';
        else if (s.starts_with("&#91;")) out += '[';
        else if (s.starts_with("&#93;")) out += ']';
        else if (parameter && s.starts_with("&#44;")) out += ',';
        else {
            out += s.front();
            s.remove_prefix(1);
            continue;
        }
        s.remove_prefix(5);
    }
    return out;
}

Segment segment(const Json& part) {
    const auto type = part.at("type").get<std::string>();
    const auto& data = part.at("data");
    check(data.is_object());
    if (type == "text") return {Segment::Text, data.at("text").get<std::string>()};
    if (type == "reply") return {Segment::Reply, std::to_string(short_id(data.at("id")))};
    if (type == "image") {
        if (!data.contains("file") || data.value("type","") == "flash") throw Error::Unsupported;
        const auto& file = data.at("file").get_ref<const std::string&>();
        if (!file.starts_with("base64://")) throw Error::Unsupported;
        check(file.size() > 9);
        return {Segment::Image, file.substr(9)};
    }
    if (type == "at") {
        if (data.at("qq") == "all") throw Error::Unsupported;
        return {Segment::Mention, id(data.at("qq"))};
    }
    throw Error::Unsupported;
}

void parse_cq(std::string_view input, std::vector<Segment>& out) {
    while (!input.empty()) {
        auto begin = input.find("[CQ:");
        if (begin != 0) out.push_back({Segment::Text, unescape(input.substr(0, begin), false)});
        if (begin == input.npos) break;
        input.remove_prefix(begin + 4);
        auto end = input.find(']');
        check(end != input.npos && end > 0);
        auto code = input.substr(0, end);
        input.remove_prefix(end + 1);
        auto comma = code.find(',');
        const auto type = std::string(code.substr(0, comma));
        Json data = Json::object();
        while (comma != code.npos) {
            code.remove_prefix(comma + 1);
            comma = code.find(',');
            auto field = code.substr(0, comma);
            auto eq = field.find('=');
            check(eq != field.npos && eq > 0);
            auto key = std::string(field.substr(0, eq));
            check(!data.contains(key));
            data[key] = unescape(field.substr(eq + 1), true);
        }
        out.push_back(segment({{"type", type}, {"data", data}}));
        check(out.size() <= 1024);
    }
}

Command command(const Json& j, const std::string& self) {
    const auto name = j.at("action").get<std::string>();
    check(!name.empty());
    const Json empty = Json::object();
    const auto& p = j.contains("params") ? j.at("params") : empty;
    check(p.is_object() && (!p.contains("self_id") || id(p.at("self_id")) == self));
    if (j.contains("self_id")) check(id(j.at("self_id")) == self);
    Command cmd;
    if (name == "get_login_info") cmd.action = Action::Login;
    else if (name == "get_version_info") cmd.action = Action::Version;
    else if (name == "get_status") cmd.action = Action::Status;
    else if (name == "get_msg" || name == "delete_msg") {
        cmd.action = name == "get_msg" ? Action::Get : Action::Recall;
        cmd.id = short_id(p.at("message_id"));
    } else if (name == "get_group_member_info" || name == "get_stranger_info") {
        cmd.action = name == "get_group_member_info" ? Action::Member : Action::Stranger;
        cmd.user = id(p.at("user_id"));
        cmd.no_cache = p.value("no_cache", false);
        if (cmd.action == Action::Member) cmd.peer = {Channel::Group, id(p.at("group_id")), {}};
    } else if (name == "send_msg" || name == "send_private_msg" || name == "send_group_msg") {
        const bool group = p.contains("group_id");
        check(group != p.contains("user_id"));
        check(name == "send_msg" || name == (group ? "send_group_msg" : "send_private_msg"));
        if (p.contains("message_type")) check(p.at("message_type") == (group ? "group" : "private"));
        cmd.action = Action::Send;
        cmd.peer = {group ? Channel::Group : Channel::Private, id(p.at(group ? "group_id" : "user_id")), {}};
        cmd.segments = segments(p.at("message"), p.value("auto_escape", false));
        if (!group) for (const auto& part : cmd.segments) check(part.kind != Segment::Mention);
    } else throw Error::UnknownAction;
    return cmd;
}
} // namespace

Json parse(std::string_view frame) {
    using Event = Json::parse_event_t;
    check(frame.find('\0') == frame.npos);
    std::vector<std::set<std::string>> keys;
    std::size_t nodes = 0;
    return Json::parse(frame, [&](int depth, Event event, Json& node) {
        check(depth <= 32 && ++nodes <= 65536);
        if (event == Event::object_start) keys.emplace_back();
        if (event == Event::key) check(keys.back().insert(node.get<std::string>()).second);
        if (event == Event::object_end) keys.pop_back();
        return true;
    });
}

Request decode(std::string_view frame, const std::string& self) {
    Request result;
    try {
        auto j = parse(frame);
        check(j.is_object());
        if (j.contains("echo")) result.echo = echo_token(frame);
        result.command = command(j, self);
    } catch (Error e) {
        result.error = e;
    } catch (const std::exception&) {
        result.error = Error::Invalid;
    }
    return result;
}

std::vector<Segment> segments(const Json& message, bool literal) {
    std::vector<Segment> out;
    if (message.is_string()) {
        const auto& text = message.get_ref<const std::string&>();
        if (literal) out.push_back({Segment::Text, text});
        else parse_cq(text, out);
    } else if (message.is_object()) out.push_back(segment(message));
    else {
        check(message.is_array() && message.size() <= 1024);
        for (const auto& part : message) out.push_back(segment(part));
    }
    check(!out.empty() && out.size() <= 1024);
    bool content = false;
    unsigned images = 0;
    for (const auto& s : out) {
        if (s.kind == Segment::Image) check(++images <= 9);
        if (s.kind == Segment::Reply) check(&s == &out.front());
        else if (!s.value.empty()) content = true;
    }
    check(content);
    return out;
}

std::string raw(const std::vector<Segment>& parts) {
    std::string text;
    for (const auto& s : parts) {
        if (s.kind == Segment::Mention) text += "[CQ:at,qq=" + s.value + "]";
        else if (s.kind == Segment::Reply) text += "[CQ:reply,id=" + s.value + "]";
        else if (s.kind == Segment::Image) text += "[CQ:image,file=image]";
        else for (char c : s.value) {
            if (c == '&') text += "&amp;";
            else if (c == '[') text += "&#91;";
            else if (c == ']') text += "&#93;";
            else text += c;
        }
    }
    return text;
}

std::string response(const Request& req, Error error, Json data) {
    Json j{{"status", error == Error::Ok ? "ok" : "failed"}, {"retcode", static_cast<int>(error)},
           {"data", error == Error::Ok ? std::move(data) : Json(nullptr)}};
    auto out = j.dump();
    if (!req.echo.empty()) {
        out.pop_back();
        out += ",\"echo\":" + req.echo + "}";
    }
    return out;
}

Json status(Status state) { return {{"online", state.online}, {"good", state.good}}; }

Json recalled(const std::string& self, Seconds time, const Peer& peer, MessageId id,
              const std::string& sender, const std::string& actor) {
    Json notice{{"time",time},{"self_id",number(self)},{"post_type","notice"},
                {"notice_type",peer.group() ? "group_recall" : "friend_recall"},
                {"user_id",number(peer.group() ? sender : peer.uin)},{"message_id",id}};
    if (peer.group()) {
        notice["group_id"] = number(peer.uin);
        notice["operator_id"] = number(actor);
    }
    return notice;
}

Json connect(const std::string& self, Seconds time) {
    return {{"self_id", number(self)}, {"time", time}, {"post_type", "meta_event"},
            {"meta_event_type", "lifecycle"}, {"sub_type", "connect"}};
}

Json heartbeat(const std::string& self, Seconds time, int interval, Status state) {
    return {{"self_id", number(self)}, {"time", time}, {"post_type", "meta_event"},
            {"meta_event_type", "heartbeat"}, {"status", status(state)}, {"interval", interval}};
}

Json message(const std::string& self, MessageId mid, const Message& msg, bool query) {
    const bool group = msg.peer.group();
    Json sender{{"user_id", number(msg.sender.uin)}, {"nickname", msg.sender.nickname}};
    if (group) {
        sender["card"] = msg.sender.card;
        if (!msg.sender.role.empty()) sender["role"] = msg.sender.role;
    }
    Json parts = Json::array();
    for (const auto& s : msg.segments) {
        if (s.kind == Segment::Image) {
            parts.push_back({{"type","image"},{"data",{{"file","image"}}}});
            continue;
        }
        const auto type = s.kind == Segment::Text ? "text" : s.kind == Segment::Mention ? "at" : "reply";
        const auto key = s.kind == Segment::Text ? "text" : s.kind == Segment::Mention ? "qq" : "id";
        parts.push_back({{"type", type}, {"data", {{key, s.value}}}});
    }
    Json event{{"time", msg.time}, {"self_id", number(self)}, {"message_type", group ? "group" : "private"},
               {"sub_type", group ? "normal" : "friend"}, {"message_id", mid}, {"sender", sender},
               {"user_id", number(msg.sender.uin)}, {"message", parts}, {"raw_message", raw(msg.segments)}, {"font", 0}};
    if (group) {
        event["group_id"] = number(msg.peer.uin);
        event["anonymous"] = nullptr;
    }
    if (query) event["real_id"] = mid;
    else event["post_type"] = "message";
    return event;
}
} // namespace ns::ob
