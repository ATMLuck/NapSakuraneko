#pragma once
#include <boost/asio/awaitable.hpp>
#include <boost/asio/steady_timer.hpp>
#include <nlohmann/json.hpp>
#include <functional>
#include <memory>

namespace ns::web {
struct ReleaseResponse {
    unsigned code{};
    std::string body, etag, retry_after, reset, remaining;
};

// All callers run on the server's single I/O executor. Only tests inject a transport.
class Updates {
public:
    using Cancel = std::function<void()>;
    using Fetch = std::function<boost::asio::awaitable<ReleaseResponse>(bool repository, std::string etag, Cancel&)>;
    using Now = std::function<std::chrono::steady_clock::time_point()>;
    explicit Updates(boost::asio::any_io_executor executor, Fetch fetch,
                     Now now = std::chrono::steady_clock::now,
                     std::chrono::milliseconds timeout = std::chrono::seconds(5));
    boost::asio::awaitable<nlohmann::json> check();
    void stop();
private:
    struct Attempt {
        Cancel cancel;
        bool done{};
    };
    boost::asio::steady_timer deadline_, waiters_;
    Fetch fetch_;
    Now now_;
    std::chrono::milliseconds timeout_;
    std::chrono::steady_clock::time_point expires_{};
    std::shared_ptr<Attempt> active_;
    nlohmann::json result_, previous_;
    std::string etag_;
    bool stopped_{};
    boost::asio::awaitable<void> request(std::shared_ptr<Attempt>);
    void finish(nlohmann::json result, std::chrono::seconds ttl);
    void abort();
};
Updates::Fetch github_releases();
} // namespace ns::web
