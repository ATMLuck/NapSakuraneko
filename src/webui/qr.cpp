#include "webui/server.hpp"
#include "main/terminal_qr.hpp"
#include "runtime/service.hpp"
#include "runtime/worker.hpp"
#include <iostream>

namespace ns::web {
using io::awaitable;
using namespace std::chrono_literals;

awaitable<std::string> Server::capture() {
    const auto page = service_.login_page();
    if (page==page_ && Clock::now()-captured_<3s && !cached_.empty()) co_return cached_;
    auto answer = co_await service_.manage("login");
    if (!answer.contains("png")) co_return "";
    auto& png = answer.at("png").get_ref<std::string&>();
    auto digest = co_await on_worker(files_,[&]() -> std::string {
        try {
            const auto bytes = media::decode(png,192*1024);
            constexpr std::string_view size196("\0\0\0\xc4\0\0\0\xc4",8);
            if (bytes.size()<24 || !bytes.starts_with("\x89PNG\r\n\x1a\n") ||
                std::string_view(bytes).substr(16,8)!=size196) return {};
            const auto info = media::inspect(bytes);
            if (info.width==196 && info.height==196) return media::digest(bytes);
        } catch (...) {}
        return {};
    });
    if (digest.empty() || stopping_ || page!=service_.login_page()) co_return "";
    page_ = page;
    captured_ = Clock::now();
    cached_digest_ = std::move(digest);
    wipe(cached_);
    cached_ = std::move(png);
    co_return cached_;
}

awaitable<Reply> Server::qr() {
    auto status = service_.login_status();
    Json result = Json::object();
    for (auto key : {"state","detail","canContinue","canRefresh","qrReady"}) result[key] = status.at(key);
    if (status.at("qrReady")==true) {
        const auto png = co_await capture();
        if (png.empty()) co_return error(409,"qr_unavailable");
        result["pngDataUrl"] = "data:image/png;base64,"+png;
    }
    co_return json(result);
}

awaitable<void> Server::log_loop() {
    while (!stopping_) {
        const auto status = service_.login_status();
        const auto page = service_.login_page();
        const std::string state = status.at("online")==true ? "online" : status.at("detail").get<std::string>();
        if (page!=page_ || Clock::now()-captured_>=3s) wipe(cached_);
        if (config_.log_qr) {
            if (state!=last_state_) {
                if (state=="online") std::cout << "[NapSakuraneko] QQ-ONLINE QQ 登录成功，身份校验通过" << std::endl;
                else if (state=="qr_expired") std::cout << "[NapSakuraneko] QR-EXPIRED 二维码已过期，请在 WebUI 点击刷新" << std::endl;
                else if (last_state_=="qr_ready") std::cout << "[NapSakuraneko] QR-HIDDEN 登录页面已切换" << std::endl;
                last_state_ = state;
            }
            if (status.at("qrReady")==true && (cached_.empty() || cached_digest_!=last_digest_)) {
                const auto png = co_await capture();
                if (!png.empty() && cached_digest_!=last_digest_) {
                    const auto digest = cached_digest_;
                    const auto block = co_await on_worker(files_,[&]{return terminal_qr(png,120,64,true);});
                    if (!block.empty() && page==service_.login_page() && !stopping_) {
                        last_digest_ = digest;
                        const auto stamp = std::to_string(now());
                        // Keep the rows prefix-free so readers can validate the entire grid.
                        const auto message = "[NapSakuraneko] QR-BEGIN " + stamp +
                            " QQ 登录二维码已就绪，请用手机 QQ 扫码\n" + block +
                            "[NapSakuraneko] QR-END " + stamp + " 仅限本次登录，请勿分享\n";
                        std::cout << message << std::flush;
                    }
                }
            }
        }
        if (stopping_) break;
        tick_.expires_after(500ms);
        co_await tick_.async_wait(io::use_awaitable);
    }
}
} // namespace ns::web
