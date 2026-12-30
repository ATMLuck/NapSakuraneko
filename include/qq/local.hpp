#pragma once
#include "qq/framing.hpp"
#include <utility>
#include <boost/asio.hpp>
#include <sys/socket.h>
#include <unistd.h>
#include <filesystem>
#include <iostream>
#include <memory>

namespace ns::local {
namespace io = boost::asio;
using namespace std::chrono_literals;
using io::awaitable;
using io::use_awaitable;
using ns::Json;
using Local = io::local::stream_protocol;
using Socket = Local::socket;
using Connection = std::shared_ptr<Socket>;

inline bool same_user(const Socket::native_handle_type fd) {
    ucred peer{};
    socklen_t size = sizeof(peer);
    return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &size) == 0 &&
           peer.uid == geteuid();
}

inline Json decode(const std::string& body) {
    auto j = Json::parse(body, [](int depth, auto, auto&) {
        if (depth > 32) throw std::invalid_argument("frame depth");
        return true;
    });
    if (!j.is_object()) throw std::invalid_argument("frame type");
    return j;
}

inline awaitable<Json> read_frame(Socket& s) {
    ns::Header h;
    co_await io::async_read(s, io::buffer(h), use_awaitable);
    std::string body(ns::length(h), '\0');
    co_await io::async_read(s, io::buffer(body), use_awaitable);
    co_return decode(body);
}

inline awaitable<void> write_frame(Socket& s, Json packet) {
    auto bytes = ns::frame(packet);
    co_await io::async_write(s, io::buffer(bytes), use_awaitable);
}

inline void close_socket(Socket& s) {
    boost::system::error_code ignored;
    s.close(ignored);
}

struct Deadline {
    io::steady_timer timer;
    explicit Deadline(Socket& s) : timer(s.get_executor()) {}
    void arm(const Connection& s, std::chrono::seconds limit) {
        timer.expires_after(limit);
        timer.async_wait([s](auto error) { if (!error) close_socket(*s); });
    }
};

inline awaitable<Json> exchange_admin(Connection s, std::filesystem::path root, Json request) {
    Deadline timeout(*s);
    timeout.arm(s,22s);
    co_await s->async_connect(Local::endpoint((root / "admin.sock").string()),use_awaitable);
    if (!same_user(s->native_handle())) throw std::runtime_error("admin peer");
    co_await write_frame(*s,std::move(request));
    co_return co_await read_frame(*s);
}

inline Json query_admin(const std::filesystem::path& root, const Json& request) {
    io::io_context ctx;
    auto result = io::co_spawn(ctx,exchange_admin(std::make_shared<Socket>(ctx),root,request),
                               io::bind_executor(ctx.get_executor(),io::use_future));
    ctx.run();
    return result.get();
}

inline int request_admin(const std::filesystem::path& root, const Json& request, const std::string& cmd) {
    if (cmd == "login" && isatty(STDOUT_FILENO)) {
        std::cerr << "Use the local login viewer.\n";
        return 2;
    }
    auto out = query_admin(root,request);
    std::cout << out.dump() << '\n';
    return out.contains("error") || out.value("outcome", "confirmed") != "confirmed" ? 1 : 0;
}
} // namespace ns::local
