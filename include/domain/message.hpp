#pragma once

#include <charconv>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace ns {
using MessageId = std::int32_t;
using Seconds = std::int64_t;

inline std::int64_t number(std::string_view value) {
    std::int64_t result{};
    if (value.empty() || value.front() == '0') throw std::invalid_argument("identifier");
    const auto end = value.data() + value.size();
    auto [p, ec] = std::from_chars(value.data(), end, result);
    if (ec != std::errc{} || p != end || result <= 0) throw std::invalid_argument("identifier");
    return result;
}

enum class Channel { Private, Group };
struct Peer {
    Channel channel = Channel::Private;
    std::string uin;
    std::string native;
    bool group() const { return channel == Channel::Group; }
    bool same(const Peer& p) const { return channel == p.channel && uin == p.uin; }
};
struct Segment {
    enum Kind { Text, Mention, Reply, Image } kind;
    std::string value; // image input is transient and never part of the stored snapshot
    std::size_t bytes{};
    bool operator==(const Segment&) const = default;
};
struct Sender {
    std::string uin, nickname, card, role;
};
struct Message {
    Peer peer;
    std::string native_id;
    Seconds time{};
    Sender sender;
    std::vector<Segment> segments;
    std::string sequence{}, reply_sequence{};
    Seconds reply_time{};
};
struct Mapping {
    MessageId id{};
    Peer peer;
    std::string native_id;
    bool recalled{};
    bool outgoing{};
};
struct Status {
    bool online{}, good{};
};
enum class Action { Login, Version, Status, Send, Get, Member, Stranger, Recall };
struct Command {
    Action action{};
    Peer peer;
    std::vector<Segment> segments;
    MessageId id{};
    std::string user;
    bool no_cache{};
};

enum class Error {
    Ok = 0, Invalid = 1400, UnknownAction = 1404, Unsupported = 1200,
    Unavailable = 1201, Missing = 1202, Busy = 1203, Uncertain = 1204
};
} // namespace ns
