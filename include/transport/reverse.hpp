#pragma once
#include "runtime/config.hpp"
#include <boost/asio/io_context.hpp>
#include <boost/asio/awaitable.hpp>
#include <boost/asio/ssl/context.hpp>
#include <boost/asio/steady_timer.hpp>
#include <deque>
#include <functional>
#include <memory>
#include <random>

namespace ns {
using Generation = std::uint64_t;
class Wire;
class RuntimeLog;

// All calls and completions run on the service's single network executor.
class Reverse {
public:
    Reverse(boost::asio::io_context& io, const Config& cfg, RuntimeLog& log);
    std::function<boost::asio::awaitable<void>(std::string)> on_frame;
    std::function<std::string(bool)> meta;
    void online(bool value);
    void stop();
    Generation generation() const { return connected_ ? epoch_ : 0; }
    bool reserve(std::size_t bytes);
    void reply(Generation gen, std::size_t reservation, std::string payload);
    bool event(Generation gen, std::string payload);
    std::size_t pulses() const { return pulses_; }
    std::size_t dropped() const { return dropped_; }
    const char* state() const;
    std::size_t failures() const { return failures_; }
    std::size_t queued() const { return queue_.size(); }
    std::size_t queued_bytes() const { return bytes_; }
    std::size_t sent_beats() const { return sent_beats_; }
    std::int64_t last_beat() const { return last_beat_; }
private:
    void start();
    void lost(bool auth);
    void pulse();
    void enqueue(std::string payload, bool heartbeat = false);
    void write();
    bool space(std::size_t bytes) const;
    boost::asio::io_context& io_;
    const Config& cfg_;
    RuntimeLog& log_;
    boost::asio::ssl::context ssl_;
    boost::asio::steady_timer retry_, heartbeat_;
    std::shared_ptr<Wire> wire_;
    Generation epoch_{};
    bool enabled_{}, connected_{}, auth_failed_{};
    std::size_t failures_{}, sent_beats_{};
    std::int64_t last_beat_{};
    int backoff_;
    std::mt19937 random_{std::random_device{}()};
    std::chrono::steady_clock::time_point since_;
    struct Frame { std::shared_ptr<std::string> payload; bool heartbeat; };
    std::deque<Frame> queue_;
    std::size_t bytes_{}, reserved_{}, slots_{}, dropped_{}, pulses_{};
};
} // namespace ns
