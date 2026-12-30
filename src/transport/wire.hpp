#pragma once
#include "transport/reverse.hpp"

namespace ns {
struct Wire {
    virtual ~Wire() = default;
    virtual void start() = 0;
    virtual void write(std::shared_ptr<std::string> text) = 0;
    virtual void cancel() = 0;
    std::function<void()> ready, written;
    std::function<boost::asio::awaitable<void>(std::string)> received;
    std::function<void(bool)> failed;
};

std::shared_ptr<Wire> plain_wire(boost::asio::io_context&, const Config&);
std::shared_ptr<Wire> tls_wire(boost::asio::io_context&, const Config&, boost::asio::ssl::context&);
} // namespace ns
