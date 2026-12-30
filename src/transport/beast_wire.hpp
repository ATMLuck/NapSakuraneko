#pragma once
#include "transport/wire.hpp"
#include <boost/asio/co_spawn.hpp>
#include <boost/asio/connect.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/ssl.hpp>
#include <boost/asio/use_awaitable.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>
#include <boost/beast/websocket/ssl.hpp>

namespace ns {
namespace io = boost::asio;
namespace beast = boost::beast;
namespace ws = beast::websocket;
using io::ip::tcp;
using io::use_awaitable;

// Separate instantiations keep the WS and WSS builds within the SDK memory budget.
template<bool Secure>
class BeastWire final : public Wire, public std::enable_shared_from_this<BeastWire<Secure>> {
    using Stream = std::conditional_t<Secure, io::ssl::stream<tcp::socket>, tcp::socket>;
    const Config& cfg_;
    ws::stream<Stream> socket_;
    tcp::resolver resolver_;
    io::steady_timer timer_;
    bool stopped_{}, auth_{};

    void deadline() {
        timer_.expires_after(std::chrono::seconds(10));
        timer_.async_wait([self = this->shared_from_this()](auto ec) {
            if (!ec && !self->stopped_) self->failed(false);
        });
    }

    io::awaitable<void> run() {
        if (stopped_) co_return;
        deadline();
        const auto& url = cfg_.endpoint;
        auto addresses = co_await resolver_.async_resolve(url.host, url.port, use_awaitable);
        if (stopped_) co_return;
        co_await io::async_connect(beast::get_lowest_layer(socket_), addresses, use_awaitable);
        if (stopped_) co_return;
        if constexpr (Secure) {
            auto& tls = socket_.next_layer();
            boost::system::error_code ec;
            io::ip::make_address(url.host, ec);
            if (ec && SSL_set_tlsext_host_name(tls.native_handle(), url.host.c_str()) != 1)
                throw std::runtime_error("SNI");
            tls.set_verify_callback(io::ssl::host_name_verification(url.host));
            co_await tls.async_handshake(io::ssl::stream_base::client, use_awaitable);
        }
        if (stopped_) co_return;
        socket_.read_message_max(cfg_.limits.frame);
        socket_.set_option(ws::stream_base::timeout{std::chrono::seconds(10), std::chrono::seconds(60), true});
        socket_.set_option(ws::stream_base::decorator([this](ws::request_type& req) {
            req.set("X-Client-Role", "Universal");
            req.set("X-Self-ID", cfg_.self);
            req.set(beast::http::field::authorization, "Bearer " + cfg_.token);
        }));
        ws::response_type response;
        try {
            co_await socket_.async_handshake(response, url.authority, url.path, use_awaitable);
        } catch (...) {
            auth_ = response.result_int() == 401 || response.result_int() == 403;
            throw;
        }
        if (stopped_) co_return;
        timer_.cancel();
        socket_.text(true);
        ready();
        beast::flat_buffer buffer(cfg_.limits.frame);
        while (!stopped_) {
            co_await socket_.async_read(buffer, use_awaitable);
            if (!socket_.got_text()) throw std::invalid_argument("binary WS frame");
            if (!stopped_) co_await received(beast::buffers_to_string(buffer.data()));
            buffer.consume(buffer.size());
        }
    }
public:
    template<typename... Args>
    BeastWire(io::io_context& ctx, const Config& cfg, Args&... args)
        : cfg_(cfg), socket_(ctx, args...), resolver_(ctx), timer_(ctx) {}
    void start() override {
        io::co_spawn(socket_.get_executor(), run(), [self = this->shared_from_this()](std::exception_ptr) {
            if (!self->stopped_) self->failed(self->auth_);
        });
    }
    void write(std::shared_ptr<std::string> text) override {
        deadline();
        socket_.async_write(io::buffer(*text), [self = this->shared_from_this(), text](auto ec, auto) {
            if (self->stopped_) return;
            self->timer_.cancel();
            if (ec) self->failed(false);
            else self->written();
        });
    }
    void cancel() override {
        stopped_ = true;
        timer_.cancel();
        resolver_.cancel();
        boost::system::error_code ec;
        beast::get_lowest_layer(socket_).close(ec);
    }
};
} // namespace ns
