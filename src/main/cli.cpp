#include "main/cli.hpp"
#include "main/terminal_qr.hpp"
#include "qq/local.hpp"
#include <csignal>
#include <optional>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <thread>

namespace ns {
namespace {
using namespace std::chrono_literals;
using Clock = std::chrono::steady_clock;
volatile std::sig_atomic_t interrupted{};
void interrupt(int) { interrupted = 1; }

const char* hint(const Json& s) {
    if (s.at("online") == true) return "QQ 已登录，账号匹配。";
    if (s.at("state") == "mismatch") return "登录账号不匹配，请检查专用资料卷和配置。";
    if (!s.at("bridge").get<bool>()) return "等待 QQ 桥接连接。";
    if (s.value("webuiEnabled",false) && s.at("state")=="login") return "请通过 WebUI 管理 QQ 登录。";
    if (s.at("canContinue") == true) return "发现已保存账号。执行 continue-login 或在登录窗口确认。";
    if (s.at("canRefresh") == true) return "二维码已过期。执行 refresh-login 或在登录窗口刷新。";
    if (s.at("qrReady") == true) return "请用手机 QQ 扫码，在手机上确认登录。";
    const auto& detail = s.at("detail");
    if (detail == "confirm_phone") return "请检查手机 QQ 上的确认提示。";
    if (detail == "qr_expired") return "二维码已过期，当前桥接不支持刷新。";
    if (detail == "qr_ready") return "当前桥接不支持获取二维码。";
    if (detail == "network_down" || detail == "msf_offline") return "QQ 网络离线，等待客户端恢复。";
    if (s.at("state") == "unavailable") return "QQ 服务不可用，请检查 doctor 中的 detail 和能力列表。";
    return "正在等待 QQ 登录状态。";
}

struct Screen {
    Screen() {
        for (int sig : {SIGINT,SIGTERM,SIGHUP,SIGQUIT,SIGTSTP}) std::signal(sig,interrupt);
        std::cout << "\033[?1049h\033[?25l" << std::flush;
    }
    ~Screen() { std::cout << "\033[0m\033[2J\033[H\033[?25h\033[?1049l" << std::flush; }
    void show(const std::string& content) {
        std::cout << "\033[2J\033[H" << content << std::flush;
    }
};

int follow(const std::filesystem::path& root, bool interactive) {
    std::optional<Screen> screen;
    if (interactive) {
        if (!isatty(STDIN_FILENO) || !isatty(STDOUT_FILENO) ||
            ::tcgetpgrp(STDIN_FILENO) != ::getpgrp() || ::tcgetpgrp(STDOUT_FILENO) != ::getpgrp()) {
            std::cerr << "请通过本机前台交互终端运行 login --terminal，禁止重定向或录制。\n";
            return 2;
        }
        screen.emplace();
    }
    const auto end = Clock::now()+5min;
    bool requested = false;
    while (!interrupted && Clock::now()<end) {
        const auto s = local::query_admin(root,{{"cmd","status"}});
        if (s.at("online") == true || s.at("state") == "mismatch") {
            screen.reset();
            std::cout << hint(s) << '\n';
            return s.at("online") == true ? 0 : 1;
        }
        if (!interactive) { std::this_thread::sleep_for(1s); continue; }
        std::string body;
        const bool quick = s.at("canContinue") == true, expired = s.at("canRefresh") == true;
        if (!quick && !expired) requested = false;
        if (s.at("qrReady") == true) {
            winsize size{};
            if (ioctl(STDOUT_FILENO,TIOCGWINSZ,&size) == 0) {
                const auto result = local::query_admin(root,{{"cmd","login"}});
                if (result.contains("png"))
                    body = terminal_qr(result.at("png").get_ref<const std::string&>(),size.ws_col,size.ws_row);
            }
            if (body.empty()) body = "尚未取得可识别的二维码，请稍候或使用本机登录窗口。";
            else if (body.front()=='\033') body += hint(s);
        } else if ((quick || expired) && !requested) {
            body = quick ? "输入 yes 并回车，使用此资料卷唯一的已保存账号登录。" :
                             "二维码已过期，输入 refresh 并回车刷新。";
        } else body = requested ? "已提交请求，请检查手机提示。" : hint(s);
        screen->show(body+"\r\nCtrl+C 退出，五分钟后自动关闭。");
        pollfd input{STDIN_FILENO,POLLIN,0};
        if (::poll(&input,1,1500)>0) {
            std::string answer;
            if (!(input.revents & POLLIN) || !std::getline(std::cin,answer) || answer=="q") break;
            if (!requested && ((quick && answer=="yes") || (expired && answer=="refresh"))) {
                const auto result = local::query_admin(root,{{"cmd",quick ? "continue-login" : "refresh-login"}});
                requested = result.value("outcome","") == "confirmed";
            }
        }
    }
    return interrupted ? 130 : 3;
}
} // namespace

int cli(const std::filesystem::path& root, std::string_view command, std::string_view option) {
    if (command=="login") {
        if (option!="--viewer" && local::query_admin(root,{{"cmd","status"}}).value("webuiEnabled",false)) {
            std::cerr << "请通过 WebUI 管理 QQ 登录。\n";
            return 1;
        }
        if (option=="--wait" || option=="--terminal") return follow(root,option=="--terminal");
        if (option=="--viewer") {
            struct stat output{};
            if (fstat(STDOUT_FILENO,&output)!=0) return 2;
            if (!S_ISFIFO(output.st_mode)) {
                sockaddr_storage peer{};
                socklen_t len=sizeof(peer);
                if (!S_ISSOCK(output.st_mode) ||
                    getpeername(STDOUT_FILENO,reinterpret_cast<sockaddr*>(&peer),&len) ||
                    peer.ss_family != AF_UNIX) return 2;
            }
            return local::request_admin(root,{{"cmd","login"}},"login");
        }
        if (!option.empty()) return 2;
        const auto s = local::query_admin(root,{{"cmd","status"}});
        std::cout << hint(s) << '\n';
        if (s.at("state") == "login") std::cout << "本机交互登录请执行 napsakuraneko login --terminal。\n";
        return s.at("state") == "mismatch" ? 1 : 0;
    }
    if (command=="status" || command=="doctor") {
        if (command=="status" && (option=="--ready" || option=="--online")) {
            const auto s = local::query_admin(root,{{"cmd","status"}});
            return s.at(option=="--ready" ? "ready" : "online") == true ? 0 : 3;
        }
        if (!option.empty() && option!="--json") return 2;
        const auto s = local::query_admin(root,{{"cmd",command}});
        if (option.empty() && isatty(STDOUT_FILENO)) {
            std::cout << hint(s) << "\nQQ " << s.at("state") << "  " << s.at("detail")
                      << "\nAstrBot " << s.at("wsState") << "  服务 " << s.at("reason") << '\n';
            if (command=="doctor") std::cout << s.dump(2) << '\n';
        } else std::cout << s.dump() << '\n';
        return 0;
    }
    if (!option.empty()) return 2;
    return local::request_admin(root,{{"cmd",command}},std::string(command));
}
} // namespace ns
