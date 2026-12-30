#pragma once
#include <cstddef>
#include <optional>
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
};
struct Trial {
    std::string direct, group;
};
struct Config {
    std::string self, database, token;
    Endpoint endpoint;
    Limits limits;
    int heartbeat = 30000, retry = 3000, retry_max = 60000;
    int snapshots = 7, mappings = 30;
    std::optional<Trial> trial{};
};
Config load_config(const std::string& file);
} // namespace ns
