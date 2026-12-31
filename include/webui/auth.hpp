#pragma once
#include "storage/store.hpp"
#include <chrono>
#include <map>
#include <string_view>

namespace ns::web {
void wipe(std::string& value) noexcept;
std::string random_hex(std::size_t bytes);
bool equal(std::string_view a, std::string_view b);
bool valid_username(std::string_view name);
bool valid_password(std::string_view password);
Administrator derive(const std::string& username, std::string_view password);
bool verify(const Administrator& admin, std::string_view password);
std::string setup_code(bool& generated);

using Clock = std::chrono::steady_clock;
class Sessions {
    struct Session {
        std::string csrf;
        Clock::time_point created, seen;
    };
    std::map<std::string,Session> sessions_;
    std::chrono::seconds idle_, lifetime_;
    void expire(Clock::time_point now);
public:
    Sessions(int idle, int lifetime): idle_(idle), lifetime_(lifetime) {}
    std::string issue(Clock::time_point now = Clock::now());
    std::string csrf(const std::string& token, Clock::time_point now = Clock::now());
    void revoke(const std::string& token) { sessions_.erase(token); }
    void clear() { sessions_.clear(); }
};

class Attempts {
    struct Window {
        unsigned failures{};
        Clock::time_point last{}, until{};
        void fail(Clock::time_point now);
    };
    Window global_;
    std::map<std::string,Window> sources_;
public:
    int retry_after(const std::string& ip, Clock::time_point now = Clock::now()) const;
    void failed(const std::string& ip, Clock::time_point now = Clock::now());
    void succeeded(const std::string& ip);
};
} // namespace ns::web
