#include "runtime/service.hpp"
#include "runtime/admin.hpp"
#include "main/cli.hpp"
#include "webui/server.hpp"
#include <boost/asio/signal_set.hpp>
#include <sys/file.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <filesystem>
#include <iostream>

namespace {
struct DirectoryLock {
    int fd;
    explicit DirectoryLock(const std::filesystem::path& path)
        : fd(::open(path.c_str(), O_DIRECTORY | O_RDONLY | O_CLOEXEC | O_NOFOLLOW)) {
        if (fd < 0 || flock(fd, LOCK_EX | LOCK_NB)) {
            if (fd >= 0) ::close(fd);
            throw std::runtime_error("directory unavailable");
        }
    }
    ~DirectoryLock() { ::close(fd); }
};
} // namespace

int main(int argc, char** argv) {
    const char* error = "Runtime directory must be private and owned by this user.";
    try {
        ::umask(0077);
        const auto* dir = std::getenv("NS_RUN_DIR");
        std::filesystem::path root = dir ? dir : "/run/napsakuraneko";
        auto validate = [&] {
            struct stat info{};
            if (!root.is_absolute() || lstat(root.c_str(), &info) != 0 || !S_ISDIR(info.st_mode) ||
                info.st_uid != geteuid() || (info.st_mode & 0077) != 0) throw std::runtime_error("runtime directory");
        };
        if (argc == 2 || argc == 3) {
            const std::string cmd = argv[1];
            if (cmd == "status" || cmd == "doctor" || cmd == "continue-login" || cmd == "login" ||
                cmd == "refresh-login") {
                validate();
                error = "Local service unavailable. Check that the core and its management socket are running.";
                return ns::cli(root,cmd,argc==3 ? argv[2] : "");
            }
        }
        if (argc != 4 || std::string_view(argv[2]) != "--config" ||
            (std::string_view(argv[1]) != "serve" && std::string_view(argv[1]) != "check-config")) {
            std::cerr << "napsakuraneko serve|check-config --config <path> | status [--json|--online|--ready] | "
                         "doctor [--json] | login [--terminal|--wait] | continue-login | refresh-login\n";
            return 2;
        }
        error = "Invalid configuration or unreadable token file. Check the account, network, access and limits.";
        ns::Settings settings;
        auto cfg = ns::load_config(argv[3],&settings);
        const auto* client = std::getenv("NS_QQ_CLIENT");
        if (client && std::string_view(client) == "1" && !cfg.access)
            throw std::runtime_error("client access settings required");
        if (std::string_view(argv[1]) == "check-config") {
            std::cout << "Configuration valid\n";
            return 0;
        }
        error = "Runtime or state directory unavailable. Check permissions and exclusive use.";
        validate();
        DirectoryLock lock(root);
        const auto state = std::filesystem::path(cfg.database).parent_path();
        std::optional<DirectoryLock> state_lock;
        if (!std::filesystem::equivalent(state, root)) state_lock.emplace(state);
        error = "State database unavailable. Check account binding, schema and write access.";
        ns::Store store(cfg.database, cfg.self, ns::now(), cfg.snapshots, cfg.mappings);
        settings.exclude_bound_account(cfg,store.account());
        error = "Service startup or runtime failure. Check sockets, TLS and media directory.";
        auto path = root / "bridge.sock";
        auto admin_path = root / "admin.sock";
        if (std::filesystem::is_socket(admin_path)) std::filesystem::remove(admin_path);
        if (std::filesystem::is_socket(path)) std::filesystem::remove(path);
        boost::asio::io_context io(1);
        ns::Service service(io, cfg, store, path.string());
        ns::Admin admin(io, admin_path.string(), service);
        boost::asio::signal_set signals(io, SIGTERM, SIGINT);
        auto command = ns::web::Control::None;
        std::optional<ns::web::Server> web;
        if (cfg.web.enable) {
            error = "WebUI startup failed. Check listen address, port, setup secret and administrator record.";
            web.emplace(io,service,cfg.web,store.administrator(),std::move(settings),[&](ns::web::Control action) {
                command = action;
                signals.cancel();
            });
        }
        signals.async_wait([&](auto, auto) {
            if (web) web->stop();
            admin.stop();
            service.stop();
        });
        error = "Service runtime failure.";
        service.start();
        io.run();
        std::filesystem::remove(path);
        std::filesystem::remove(admin_path);
        // start-probe owns both processes. Only this core exit code requests a
        // full restart. The desktop's exit 75 remains reserved for unbinding.
        return command == ns::web::Control::Restart ? 76 : 0;
    } catch (const std::exception&) {
        std::cerr << error << '\n';
        return 1;
    }
}
