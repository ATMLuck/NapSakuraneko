#include "runtime/admin.hpp"
#include "runtime/service.hpp"

namespace ns {
using namespace local;

Admin::Admin(io::io_context& io, const std::string& path, Service& service)
    : server_(io, Local::endpoint(path)), service_(service) {
    io::co_spawn(io, accept(), [this,&io](std::exception_ptr e) {
        if (e && server_.is_open()) io.stop();
    });
}

awaitable<void> Admin::accept() {
    for (;;) {
        auto socket = std::make_shared<Socket>(server_.get_executor());
        co_await server_.async_accept(*socket, use_awaitable);
        if (active_ >= 8 || !same_user(socket->native_handle())) continue;
        ++active_;
        io::co_spawn(server_.get_executor(), handle(socket), [this](std::exception_ptr) { --active_; });
    }
}

awaitable<void> Admin::handle(Connection socket) {
    local::Deadline timeout(*socket);
    timeout.arm(socket, 2s);
    auto packet = co_await read_frame(*socket);
    if (packet.size() != 1 || !packet.at("cmd").is_string()) co_return;
    if (service_.web_enabled() && packet.at("cmd") != "status" && packet.at("cmd") != "doctor") {
        Json denied{{"error","webui_required"}};
        co_await write_frame(*socket,std::move(denied));
        co_return;
    }
    timeout.arm(socket, 7s);
    auto answer = co_await service_.manage(packet.at("cmd").get<std::string>());
    co_await write_frame(*socket, std::move(answer));
}
} // namespace ns
