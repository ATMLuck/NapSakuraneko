#pragma once
#include "domain/message.hpp"
#include <boost/asio/thread_pool.hpp>
#include <nlohmann/json.hpp>
#include <atomic>
#include <chrono>
#include <deque>

namespace ns {
// Accept only compile-time labels. Runtime IDs, credentials and exception text
// must never reach stdout, even on unexpected bridge responses.
struct LogText {
    const char* value;
    consteval LogText(const char* text) : value(text) {}
};

class RuntimeLog {
    static constexpr std::size_t limit = 200;
    struct Entry {
        nlohmann::json data;
        MessageId id{};
        std::chrono::steady_clock::time_point expires{};
    };
    std::deque<Entry> entries_;
    std::uint64_t serial_{};
    std::atomic_size_t pending_{};
    boost::asio::thread_pool writer_{1};
    void write(const char* level, LogText source, LogText message);
public:
    ~RuntimeLog();
    // Producers and readers are confined to the one service executor.
    void info(LogText source, LogText text) { write("info",source,text); }
    void warn(LogText source, LogText text) { write("warn",source,text); }
    void error(LogText source, LogText text) { write("error",source,text); }
    void message(MessageId id, bool outgoing, const Message& msg, bool preview);
    void forget(MessageId id);
    void clear_messages();
    void expire();
    nlohmann::json entries();
};
} // namespace ns
