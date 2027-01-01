#pragma once
#include <cstddef>
#include <optional>
#include <set>
#include <string>

namespace ns {
struct Endpoint {
    bool tls{};
    std::string host, authority, port, path;
    explicit Endpoint(const std::string& url);
};
struct Limits {
    std::size_t frame = 16777216, items = 256, bytes = 33554432;
    int query_ms = 5000, send_ms = 15000;
    int image_ms = 60000;
    std::size_t image_bytes = 8388608;
};
struct Trial {
    std::string direct, group;
};
struct Access {
    bool all_private{}, all_groups{}, validation{}, features{}, mention_only{}, images{}, login_only{};
    std::set<std::string> users, groups;
    bool allows(bool group, const std::string& uin) const {
        return group ? all_groups || groups.contains(uin) : all_private || users.contains(uin);
    }
    bool empty() const { return !all_private && !all_groups && users.empty() && groups.empty(); }
};
struct WebConfig {
    bool enable{}, log_qr = true;
    std::string listen = "0.0.0.0", public_url, static_dir = "/usr/share/napsakuraneko/webui";
    int port = 6960, idle = 7200, lifetime = 43200;
};
struct Config {
    std::string self, database, token;
    Endpoint endpoint;
    Limits limits;
    int heartbeat = 30000, retry = 3000, retry_max = 60000;
    int snapshots = 7, mappings = 30;
    std::optional<Trial> trial{};
    std::optional<Access> access{};
    WebConfig web{};
};
class Settings;
Config load_config(const std::string& file, Settings* settings = nullptr);
} // namespace ns
