#pragma once
#include "webui/auth.hpp"
#include "runtime/config.hpp"
#include <boost/asio/awaitable.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/asio/thread_pool.hpp>
#include <nlohmann/json.hpp>
#include <set>

namespace ns {
class Service;
namespace web {
using Json = nlohmann::json;
namespace io = boost::asio;
struct Request {
    std::string method, path, ip, token, csrf;
    bool json{};
    std::string& body;
};
struct Reply {
    int code;
    std::string body;
    std::string type = "application/json; charset=utf-8";
    std::optional<std::string> cookie{};
    int retry{};
};
inline Reply json(const Json& data) { return {200,data.dump()}; }
inline Reply error(int status, const char* code) {
    return {status,Json{{"error",code}}.dump()};
}
Reply static_file(const std::string& root, const std::string& path);
class Server {
    using Socket = io::ip::tcp::socket;
    Service& service_;
    const WebConfig& config_;
    io::ip::tcp::acceptor acceptor_;
    std::set<std::shared_ptr<Socket>> sockets_;
    io::thread_pool crypto_{1}, files_{2};
    io::steady_timer tick_;
    Sessions sessions_;
    Attempts attempts_;
    std::optional<Administrator> admin_;
    std::string setup_, last_digest_, last_state_;
    bool busy_{}, stopping_{};
    io::awaitable<void> accept();
    io::awaitable<void> handle(std::shared_ptr<Socket> owner);
    io::awaitable<Reply> route(const Request& req);
    io::awaitable<Reply> credential(const Request& req, Json& input);
    Reply state(const std::string& token);
    io::awaitable<Reply> qr();
    io::awaitable<void> log_loop();
    io::awaitable<std::string> capture();
    std::string cached_, cached_digest_;
    std::uint64_t page_{};
    Clock::time_point captured_{};
public:
    Server(io::io_context& io, Service& service, const WebConfig& config, std::optional<Administrator> admin);
    ~Server();
    void stop();
};
} // namespace web
} // namespace ns
