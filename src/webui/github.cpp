#include "webui/updates.hpp"
#include <boost/asio/connect.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/ssl.hpp>
#include <boost/asio/use_awaitable.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>

namespace ns::web {
namespace io = boost::asio;
namespace http = boost::beast::http;
using io::ip::tcp;
using io::use_awaitable;

Updates::Fetch github_releases() {
    // Load trust roots once at startup. A missing CA store must not block WebUI login.
    auto tls = std::make_shared<io::ssl::context>(io::ssl::context::tls_client);
    boost::system::error_code error;
    tls->set_default_verify_paths(error);
    if (error) return {};
    return [tls](bool repo, std::string etag, Updates::Cancel& cancel) -> io::awaitable<ReleaseResponse> {
        constexpr auto host = "api.github.com";
        auto executor = co_await io::this_coro::executor;
        auto dns = std::make_shared<tcp::resolver>(executor);
        auto socket = std::make_shared<io::ssl::stream<tcp::socket>>(executor,*tls);
        cancel = [dns,socket] {
            dns->cancel();
            boost::system::error_code ignored;
            socket->next_layer().close(ignored);
        };
        socket->set_verify_mode(io::ssl::verify_peer);
        socket->set_verify_callback(io::ssl::host_name_verification(host));
        if (SSL_set_tlsext_host_name(socket->native_handle(),host)!=1) co_return ReleaseResponse{};
        auto results = co_await dns->async_resolve(host,"443",use_awaitable);
        co_await io::async_connect(socket->next_layer(),results,use_awaitable);
        co_await socket->async_handshake(io::ssl::stream_base::client,use_awaitable);
        http::request<http::empty_body> req(http::verb::get,repo ?
            "/repos/ATMLuck/NapSakuraneko" : "/repos/ATMLuck/NapSakuraneko/releases/latest",11);
        req.set(http::field::host,host);
        req.set(http::field::accept,"application/vnd.github+json");
        req.set(http::field::user_agent,"NapSakuraneko");
        if (!etag.empty()) req.set(http::field::if_none_match,etag);
        req.keep_alive(false);
        co_await http::async_write(*socket,req,use_awaitable);
        boost::beast::flat_buffer buffer;
        http::response_parser<http::string_body> parser;
        parser.header_limit(16384);
        parser.body_limit(512*1024);
        co_await http::async_read(*socket,buffer,parser,use_awaitable);
        auto& r = parser.get();
        cancel = {};
        co_return ReleaseResponse{r.result_int(),std::move(r.body()),std::string(r[http::field::etag]),
            std::string(r[http::field::retry_after]),std::string(r["X-RateLimit-Reset"]),
            std::string(r["X-RateLimit-Remaining"])};
    };
}
} // namespace ns::web
