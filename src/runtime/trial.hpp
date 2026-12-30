#pragma once
#include "domain/message.hpp"
#include "runtime/config.hpp"
#include <chrono>

namespace ns {
// A successful event enqueue grants one narrowly scoped reply. A new WS or
// client session cannot consume an old grant, even if it received a late action.
struct TrialRoute {
    using Clock = std::chrono::steady_clock;
    std::uint64_t connection{}, client{};
    Clock::time_point until{};
    std::string source, outcome = "idle";
    std::size_t reported{};
    bool used{};

    bool accepts(const Config& cfg, const Message& msg, Seconds now) const {
        if (used || msg.sender.uin == cfg.self || msg.time < now - 60 || msg.time > now + 30) return false;
        if (msg.peer.group())
            return msg.peer.uin == cfg.trial->group && msg.segments.size() == 2 &&
                   msg.segments[0] == Segment{Segment::Mention,cfg.self} &&
                   msg.segments[1] == Segment{Segment::Text," /nsc"};
        return msg.peer.uin == cfg.trial->direct && msg.sender.uin == msg.peer.uin &&
               msg.segments.size() == 1 && msg.segments.front() == Segment{Segment::Text,"/nsc"};
    }

    void grant(const Message& msg, std::uint64_t gen, std::uint64_t epoch) {
        if (used) return;
        ++reported;
        connection = gen;
        client = epoch;
        source = msg.native_id;
        until = Clock::now() + std::chrono::seconds(60);
    }

    bool consume(const Config& cfg, const Command& cmd, std::uint64_t gen, std::uint64_t epoch) {
        if (used || !gen || gen != connection || epoch != client || Clock::now() >= until ||
            cmd.peer.uin != (cmd.peer.group() ? cfg.trial->group : cfg.trial->direct) ||
            cmd.segments.size() != 1 || cmd.segments.front() != Segment{Segment::Text,"NS-C OK"}) return false;
        used = true;
        outcome = "pending";
        return true;
    }
};
} // namespace ns
