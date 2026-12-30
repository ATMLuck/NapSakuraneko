#include "qq/probe.hpp"
#include "qq/local.hpp"

#include <sys/file.h>
#include <fcntl.h>
#include <sys/stat.h>

namespace {
using namespace ns::local;

class Server {
    io::io_context ctx_{1};
    Local::acceptor bridge_{ctx_}, admin_{ctx_};
    ns::Probe probe_;
    Connection client_;
    io::steady_timer pending_{ctx_};
    std::optional<Json> result_;
    bool waiting_ = false;

    void complete(Json answer) {
        if (!waiting_) return;
        result_ = std::move(answer);
        pending_.cancel();
    }

    awaitable<void> bridge(Connection s) {
        if (client_) co_return;
        client_ = s;
        Deadline deadline(*s);
        try {
            deadline.arm(s, 5s);
            auto greeting = co_await read_frame(*s);
            auto welcome = probe_.welcome(greeting);
            co_await write_frame(*s, std::move(welcome));
            for (;;) {
                deadline.arm(s, 35s);
                auto packet = co_await read_frame(*s);
                if (packet.at("kind") == "event") {
                    const bool busy = probe_.busy();
                    probe_.event(packet);
                    if (busy && !probe_.busy()) complete(Json{{"outcome","unknown"}});
                } else {
                    auto reply = probe_.result(packet);
                    if (!reply.is_null()) complete(std::move(reply));
                }
            }
        } catch (const std::exception&) {
            // Never include frame contents, native errors or account data in logs.
            if (probe_.busy()) complete(Json{{"outcome","unknown"}});
            probe_.disconnected();
            close_socket(*s);
            client_.reset();
        }
    }

    awaitable<Json> dispatch(Json command) {
        const auto cmd = command.at("cmd").get<std::string>();
        if (cmd == "status") co_return probe_.status();
        if (waiting_) co_return Json({{"error","busy"}});
        if (cmd == "bind") {
            probe_.bind(command);
            command["cmd"] = "subscribe";
        }
        auto packet = probe_.request(command);
        auto s = client_;
        waiting_ = true;
        result_.reset();
        pending_.expires_after(15s);
        Deadline write_deadline(*s);
        write_deadline.arm(s, 3s);
        try {
            co_await write_frame(*s, std::move(packet));
            write_deadline.timer.cancel();
            if (!result_) {
                boost::system::error_code ignored;
                co_await pending_.async_wait(io::redirect_error(use_awaitable, ignored));
            }
        } catch (const std::exception&) {
            close_socket(*s);
        }
        waiting_ = false;
        if (!result_) {
            probe_.timeout();
            co_return Json({{"outcome","unknown"}});
        }
        co_return std::move(*result_);
    }

    awaitable<void> admin(Connection s) {
        Deadline deadline(*s);
        deadline.arm(s, 3s);
        Json answer;
        try {
            auto cmd = co_await read_frame(*s);
            deadline.arm(s, 20s);
            answer = co_await dispatch(std::move(cmd));
        } catch (const std::exception&) {
            answer = {{"error","invalid_command_or_state"}};
        }
        if (s->is_open()) co_await write_frame(*s, std::move(answer));
    }

    awaitable<void> accept(Local::acceptor& listener, bool is_bridge) {
        for (;;) {
            auto s = std::make_shared<Socket>(ctx_);
            co_await listener.async_accept(*s, use_awaitable);
            if (!same_user(s->native_handle())) continue;
            io::co_spawn(ctx_, is_bridge ? bridge(s) : admin(s),
                         [](std::exception_ptr) { /* Malformed local request or EOF. */ });
        }
    }

public:
    void run(const std::filesystem::path& root) {
        // The directory lock is released by the kernel even on abnormal exit.
        const int fd = ::open(root.c_str(), O_DIRECTORY | O_RDONLY | O_CLOEXEC);
        if (fd < 0 || flock(fd, LOCK_EX | LOCK_NB) != 0)
            throw std::runtime_error("already running");
        auto start = [&](Local::acceptor& listener, const char* name, bool is_bridge) {
            auto path = root / name;
            if (std::filesystem::is_socket(path)) std::filesystem::remove(path);
            listener.open();
            listener.bind(Local::endpoint(path.string()));
            listener.listen(8);
            io::co_spawn(ctx_, accept(listener, is_bridge), [this](std::exception_ptr e) {
                if (e) ctx_.stop();
            });
        };
        start(bridge_, "bridge.sock", true);
        start(admin_, "admin.sock", false);
        io::signal_set signals(ctx_, SIGTERM, SIGINT);
        signals.async_wait([this](auto, auto) { ctx_.stop(); });
        ctx_.run();
        std::filesystem::remove(root / "bridge.sock");
        std::filesystem::remove(root / "admin.sock");
        ::close(fd);
    }
};

int cli(const std::filesystem::path& root, int argc, char** argv) {
    std::string cmd = argv[1];
    Json request = {{"cmd", cmd}};
    if (cmd == "bind" && argc == 2) {
        std::string line;
        if (!std::getline(std::cin, line) || line.size() > 512) return 2;
        request = decode(line);
        request["cmd"] = "bind";
    } else if (cmd == "send" && argc == 3) {
        request["channel"] = argv[2];
    } else if (argc != 2 || (cmd != "status" && cmd != "login" && cmd != "subscribe" &&
                             cmd != "continue-login")) {
        return 2;
    }
    return request_admin(root, request, cmd);
}
} // namespace

int main(int argc, char** argv) {
    try {
        ::umask(0077);
        const auto* dir = std::getenv("NS_RUN_DIR");
        std::filesystem::path root = dir ? dir : "/run/napsakuraneko";
        struct stat info{};
        if (!root.is_absolute() || lstat(root.c_str(), &info) != 0 || !S_ISDIR(info.st_mode)
            || info.st_uid != geteuid() || (info.st_mode & 0077) != 0)
            throw std::runtime_error("private directory required");
        if (argc == 2 && std::string_view(argv[1]) == "serve") {
            Server{}.run(root);
            return 0;
        }
        if (argc >= 2) return cli(root, argc, argv);
        std::cerr << "qq-probe serve | status | login | continue-login | bind | subscribe | send private|group\n";
    } catch (const std::exception&) {
        std::cerr << "Probe unavailable or invalid input. Check the private runtime directory and service.\n";
    }
    return 2;
}
