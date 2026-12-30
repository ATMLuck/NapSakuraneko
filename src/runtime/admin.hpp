#pragma once
#include "qq/local.hpp"

namespace ns {
class Service;
class Admin {
    local::Local::acceptor server_;
    Service& service_;
    std::size_t active_{};
    local::io::awaitable<void> accept();
    local::io::awaitable<void> handle(local::Connection socket);
public:
    Admin(local::io::io_context& io, const std::string& path, Service& service);
    void stop() { server_.close(); }
};
} // namespace ns
