#include "runtime/log.hpp"
#include <boost/asio/post.hpp>
#include <chrono>
#include <cstdio>
#include <ctime>

namespace ns {
RuntimeLog::~RuntimeLog() { writer_.join(); }

void RuntimeLog::write(const char* level, LogText source, LogText message) {
    using namespace std::chrono;
    const auto stamp = system_clock::now();
    const auto ms = duration_cast<milliseconds>(stamp.time_since_epoch()).count();
    if (entries_.size() == limit) entries_.pop_front();
    entries_.push_back({{{"id",++serial_},{"time",ms},{"level",level},
                        {"source",source.value},{"message",message.value}}});

    // A slow container log driver must not stall the gateway or grow an
    // unbounded queue. A single stdio write keeps QR blocks uninterrupted.
    if (pending_.load() >= limit) return;
    ++pending_;
    boost::asio::post(writer_,[this,stamp,level,source,message] {
        const auto t = system_clock::to_time_t(stamp);
        std::tm tm{};
        char when[32]{};
        gmtime_r(&t,&tm);
        std::strftime(when,sizeof(when),"%FT%TZ",&tm);
        std::fprintf(stdout,"[NapSakuraneko] %s [%s] [%s] %s\n",when,level,source.value,message.value);
        std::fflush(stdout);
        --pending_;
    });
}

void RuntimeLog::message(MessageId id, bool outgoing, const Message& msg, bool preview) {
    if (outgoing) info("QQ","消息发送已确认");
    else info("QQ","收到消息");
    if (!preview) return;
    // The worker above captured only constant labels. Never serialize a QQ
    // packet, image value, message identifier or contact into this projection.
    std::string text;
    constexpr std::size_t max_bytes = 1024;
    for (const auto& part : msg.segments) {
        std::string_view value;
        switch (part.kind) {
        case Segment::Text: value = part.value; break;
        case Segment::Mention: value = "[@]"; break;
        case Segment::Reply: value = "[引用]"; break;
        case Segment::Image: value = "[图片]"; break;
        default: value = "[媒体]"; break;
        }
        auto count = max_bytes - text.size();
        if (value.size() <= count) { text.append(value); continue; }
        while (count && (static_cast<unsigned char>(value[count]) & 0xc0) == 0x80) --count;
        text.append(value.substr(0,count)).append("…");
        break;
    }
    auto& entry = entries_.back();
    entry.id = id;
    entry.expires = std::chrono::steady_clock::now() + std::chrono::minutes(30);
    entry.data["chat"] = {{"direction",outgoing ? "sent" : "received"},
                          {"channel",msg.peer.group() ? "group" : "private"},{"text",std::move(text)}};
}

void RuntimeLog::forget(MessageId id) {
    if (id) std::erase_if(entries_,[id](const Entry& entry) { return entry.id == id; });
}

void RuntimeLog::clear_messages() {
    std::erase_if(entries_,[](const Entry& entry) { return entry.id != 0; });
}

void RuntimeLog::expire() {
    const auto now = std::chrono::steady_clock::now();
    std::erase_if(entries_,[now](const Entry& entry) { return entry.id && entry.expires <= now; });
}

nlohmann::json RuntimeLog::entries() {
    expire();
    auto result = nlohmann::json::array();
    for (const auto& entry : entries_) result.push_back(entry.data);
    return result;
}
} // namespace ns
