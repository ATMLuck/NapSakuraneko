#pragma once

#include <cstdint>
#include <optional>
#include <string>

namespace ns {
enum class Channel { Private, Group };

struct Target {
    std::string uin;
    std::string native_peer;
    std::string last_id;
    std::uint64_t received = 0;
    std::string outcome = "idle";
    std::int64_t timestamp = 0;
};

struct Account {
    std::string expected;
    Target direct;
    Target group;
    Target& target(Channel kind) { return kind == Channel::Group ? group : direct; }
};
} // namespace ns
