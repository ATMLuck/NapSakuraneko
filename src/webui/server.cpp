#include "webui/server.hpp"
#include "runtime/service.hpp"
#include "runtime/worker.hpp"
#include <boost/asio/redirect_error.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>
#include <openssl/crypto.h>
#include <iostream>

namespace ns::web {
namespace beast = boost::beast;
namespace http = beast::http;
using namespace std::chrono_literals;
using io::awaitable;
using io::use_awaitable;
namespace {
std::string session_cookie(std::string_view cookies) {
    std::string token;
    while (!cookies.empty()) {
        const auto end = cookies.find(';');
        auto part = cookies.substr(0,end);
        while (part.starts_with(' ') || part.starts_with('\t')) part.remove_prefix(1);
        if (part.starts_with("ns_session=")) {
            if (!token.empty() || part.size()!=75) return {};
            token = part.substr(11);
        }
        if (end==cookies.npos) break;
        cookies.remove_prefix(end+1);
    }
    return token;
}
bool is_json(std::string_view type) {
    const auto semi = type.find(';');
    return beast::iequals(type.substr(0,semi),"application/json");
}
} // namespace

Server::Server(io::io_context& ctx, Service& service, const WebConfig& cfg, std::optional<Administrator> admin,
               Settings settings, std::function<void(Control)> control)
    : service_(service), config_(cfg), acceptor_(ctx), tick_(ctx),
      updates_(ctx.get_executor(),service.restricted() || std::getenv("NS_UPDATES_OFFLINE")
          ? Updates::Fetch{} : github_releases()), sessions_(cfg.idle,cfg.lifetime),
      admin_(std::move(admin)), settings_(std::move(settings)), control_(std::move(control)) {
    bool generated{};
    if (!admin_) setup_ = setup_code(generated);
    else if (!valid_username(admin_->username)) throw std::runtime_error("invalid administrator");
    const auto address = io::ip::make_address(cfg.listen);
    const io::ip::tcp::endpoint endpoint(address,static_cast<unsigned short>(cfg.port));
    acceptor_.open(endpoint.protocol());
    acceptor_.set_option(io::socket_base::reuse_address(true));
    acceptor_.bind(endpoint);
    acceptor_.listen(32);
    std::cout << "[NapSakuraneko] WebUI ";
    if (!cfg.public_url.empty()) std::cout << cfg.public_url;
    else std::cout << "http://" << (address.is_v6() ? "[::1]" : "127.0.0.1") << ":" << cfg.port
                   << "/ （本机示例，远程请使用映射地址或 HTTPS 反向代理）";
    std::cout << std::endl;
    if (generated) std::cout << "[NapSakuraneko] WebUI setup code: " << setup_ << std::endl;
    io::co_spawn(ctx,accept(),[this,&ctx](std::exception_ptr e){ if (e && !stopping_) ctx.stop(); });
    io::co_spawn(ctx,log_loop(),[this](std::exception_ptr e){
        if (e && !stopping_) std::cerr << "QR logging unavailable\n";
    });
}
Server::~Server() {
    crypto_.join();
    files_.join();
    wipe(setup_);
    wipe(cached_);
}
void Server::stop() {
    stopping_ = true;
    updates_.stop();
    tick_.cancel();
    acceptor_.close();
    boost::system::error_code ignored;
    for (auto& socket : sockets_) socket->close(ignored);
}
awaitable<void> Server::accept() {
    while (!stopping_) {
        auto socket = std::make_shared<Socket>(acceptor_.get_executor());
        co_await acceptor_.async_accept(*socket,use_awaitable);
        if (stopping_ || sockets_.size()>=32) continue;
        sockets_.insert(socket);
        io::co_spawn(acceptor_.get_executor(),handle(socket),[this,socket](std::exception_ptr){
            boost::system::error_code ignored;
            socket->close(ignored);
            sockets_.erase(socket);
        });
    }
}

awaitable<void> Server::handle(std::shared_ptr<Socket> owner) {
    auto& socket = *owner;
    // One HTTP/1 request per socket. Bound both slow reads and blocked writes.
    io::steady_timer timeout(socket.get_executor(),15s);
    timeout.async_wait([owner](auto ec){
        if (!ec) { boost::system::error_code ignored; owner->close(ignored); }
    });
    const auto ip = socket.remote_endpoint().address().to_string();
    beast::flat_static_buffer<16384> buffer;
    // Consumed bytes still occupy the fixed HTTP read buffer, including form data.
    struct CleanBuffer {
        beast::flat_static_buffer<16384>& input;
        ~CleanBuffer() {
            input.consume(input.size());
            auto data = input.prepare(input.capacity());
            OPENSSL_cleanse(data.data(),data.size());
        }
    } clean{buffer};
    http::request_parser<http::string_body> parser;
    parser.header_limit(8192);
    parser.body_limit(8192);
    auto& req = parser.get();
    struct Erase { std::string& body; ~Erase(){ wipe(body); } } erase{req.body()};
    boost::system::error_code ec;
    co_await http::async_read(socket,buffer,parser,io::redirect_error(use_awaitable,ec));
    if (stopping_ || !socket.is_open()) co_return;
    Reply result = error(400,"invalid_request");
    const auto secure = req["X-Forwarded-Proto"]=="https" || config_.public_url.starts_with("https://");
    if (ec==http::error::body_limit || ec==http::error::header_limit) result = error(413,"too_large");
    else if (!ec && req.count(http::field::host)==1 && !req[http::field::host].empty() &&
             req.count(http::field::cookie)<=1 && req.count(http::field::origin)<=1 &&
             req.count(http::field::content_type)<=1 && req.count("X-NS-CSRF")<=1) {
        const std::string host(req[http::field::host]), origin(req[http::field::origin]);
        const auto expected = !config_.public_url.empty() ? config_.public_url.substr(0,config_.public_url.size()-1) :
                              (secure ? "https://" : "http://")+host;
        Request input{std::string(req.method_string()),std::string(req.target()),ip,
                      session_cookie(req[http::field::cookie]),std::string(req["X-NS-CSRF"]),
                      is_json(req[http::field::content_type]),req.body()};
        if ((req.count(http::field::origin) && origin!=expected) || req["Sec-Fetch-Site"]=="cross-site")
            result = error(403,"forbidden_origin");
        else {
            try { result = co_await route(input); }
            catch (...) { result = error(503,"unavailable"); }
        }
    }
    wipe(req.body());
    // A verified operation stays accepted even if the browser disconnects.
    // Let the HTTP write complete before the shutdown closes all sockets.
    struct AfterReply {
        Server& server;
        Control command;
        ~AfterReply() {
            if (command != Control::None && !server.stopping_) server.control_(command);
        }
    } after{*this,result.control};
    if (!socket.is_open()) co_return;
    http::response<http::string_body> response(static_cast<http::status>(result.code),11);
    response.keep_alive(false);
    response.set(http::field::content_type,result.type);
    response.set(http::field::cache_control,"no-store");
    response.set("X-Content-Type-Options","nosniff");
    response.set("X-Frame-Options","DENY");
    response.set("Referrer-Policy","no-referrer");
    response.set("Content-Security-Policy","default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (result.cookie) {
        auto cookie = "ns_session="+*result.cookie+"; Path=/; HttpOnly; SameSite=Strict";
        if (result.cookie->empty()) cookie += "; Max-Age=0";
        if (secure) cookie += "; Secure";
        response.set(http::field::set_cookie,cookie);
    }
    if (result.retry) response.set(http::field::retry_after,std::to_string(result.retry));
    response.content_length(result.body.size());
    if (req.method()!=http::verb::head) response.body() = std::move(result.body);
    co_await http::async_write(socket,response,io::redirect_error(use_awaitable,ec));
}
} // namespace ns::web
