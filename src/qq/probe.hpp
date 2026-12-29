#pragma once

#include "domain/probe.hpp"
#include <nlohmann/json.hpp>
#include <array>
#include <string_view>

namespace ns {
using Json = nlohmann::json;
inline constexpr std::size_t max_frame = 1024 * 1024;
using Header = std::array<unsigned char, 4>;
std::string frame(const Json& value);
std::size_t length(Header header);
std::string nonce();

// Owned by a single io_context. All public status is redacted.
class Probe {
public:
    Json welcome(const Json& hello);
    void disconnected();
    void event(const Json& packet);
    Json bind(const Json& config);
    Json status() const;
    Json request(const Json& command);
    Json result(const Json& packet);
    void timeout();
    bool busy() const { return !pending_id_.empty(); }
    bool connected() const { return !session_.empty(); }
    bool active() const { return online_ && matched(); }
    std::string session() const { return session_; }

private:
    bool matched() const;
    void reset_routes();
    bool subscribed_ = false, subscribing_ = false, qr_ = false;
    bool announced_receive_ = false, announced_send_ = false, announced_qr_ = false;
    bool announced_continue_ = false, requesting_qr_ = false;
    std::string detail_;
    std::string session_, self_, state_ = "offline", pending_id_, client_;
    std::uint64_t seq_ = 0;
    std::optional<Account> account_;
    std::optional<Channel> pending_send_;
    bool online_ = false, can_send_ = false, can_receive_ = false;
};
} // namespace ns
