#pragma once

#include "domain/message.hpp"
#include "qq/framing.hpp"
#include "runtime/config.hpp"
#include <boost/asio/awaitable.hpp>
#include <boost/asio/local/stream_protocol.hpp>
#include <boost/asio/steady_timer.hpp>
#include <deque>
#include <functional>
#include <map>
#include <set>

namespace ns {
class RuntimeLog;
using Deadline = std::chrono::steady_clock::time_point;
struct Result {
    Error error = Error::Unavailable;
    Json data;
};
class Bridge {
    using Local = boost::asio::local::stream_protocol;
    using Socket = Local::socket;
    struct Pending {
        boost::asio::steady_timer timer;
        std::function<bool()> valid;
        bool& delivered;
        Json packet;
        std::string bytes;
        std::optional<Result> result;
        bool quick_login{};
    };
    boost::asio::io_context& io_;
    RuntimeLog& log_;
    Local::acceptor server_;
    boost::asio::steady_timer write_deadline_;
    const std::string& self_;
    const bool managed_;
    bool resetting_{}, require_login_{}, login_seen_{}, binding_{};
    std::string candidate_;
    Json scope() const;
    const std::optional<Trial> trial_;
    const std::optional<Access> access_;
    std::string state_ = "disconnected", detail_, last_loss_, client_build_;
    Deadline last_report_{};
    std::uint64_t connections_{}, losses_{}, logins_{}, page_{};
    int msf_ = -1;
    std::shared_ptr<Socket> socket_;
    std::set<std::string> capabilities_;
    std::string session_;
    std::uint64_t epoch_{}, seq_{};
    bool online_{}, writing_{};
    std::deque<std::shared_ptr<Pending>> queue_;
    std::map<std::string, std::shared_ptr<Pending>> pending_;
    void offline(bool mismatch = false);
    void packet(const Json& j);
    void write_next();
    boost::asio::awaitable<void> accept();
    boost::asio::awaitable<void> read(std::shared_ptr<Socket> s);
public:
    Bridge(boost::asio::io_context& io, const Config& config, const std::string& path, RuntimeLog& log);
    bool binding() const { return binding_; }
    std::function<void(bool mismatch, std::string nickname)> changed;
    std::function<void(const Json&, bool recall)> incoming;
    std::function<boost::asio::awaitable<void>(const std::string&)> bind_account;
    void require_login(bool value) { require_login_ = value; }
    bool begin_reset();
    boost::asio::awaitable<void> finish_reset();
    void start();
    void stop();
    bool online() const { return online_; }
    Json status() const;
    Json capabilities() const;
    bool login_ready(std::string_view command) const;
    std::uint64_t page() const { return page_; }
    bool network_down() const { return !online_ && detail_ == "network_down"; }
    std::uint64_t epoch() const { return epoch_; }
    bool supports(const std::string& capability) const { return capabilities_.contains(capability); }
    boost::asio::awaitable<Result> call(const std::string& id, const std::string& name, const Json& data,
                                        Deadline end, std::function<bool()> valid, bool& delivered);
};

Message incoming_message(const Json& data, const std::string& self, bool recall);
Json send_data(const Command& cmd, const std::string& reply_native);
} // namespace ns
