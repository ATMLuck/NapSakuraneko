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

    bool take(std::uint64_t gen, std::uint64_t epoch) {
        if (used || !gen || gen != connection || epoch != client || Clock::now() >= until) return false;
        used = true;
        outcome = "pending";
        return true;
    }

    bool consume(const Config& cfg, const Command& cmd, std::uint64_t gen, std::uint64_t epoch) {
        return cmd.peer.uin == (cmd.peer.group() ? cfg.trial->group : cfg.trial->direct) &&
               cmd.segments.size() == 1 && cmd.segments.front() == Segment{Segment::Text,"NS-C OK"} &&
               take(gen, epoch);
    }
};

// An extra outbound restriction only for the interactive verification overlay.
// Configuration validation guarantees exactly one peer per channel in this mode.
struct TextCheck {
    TrialRoute p1, p2, g1;
    void observe(const Message& msg, const std::string& self, std::uint64_t gen, std::uint64_t epoch) {
        const auto& parts = msg.segments;
        if (parts.size() != (msg.peer.group() ? 2u : 1u) || parts.back().kind != Segment::Text) return;
        const auto& text = parts.back().value;
        if (msg.peer.group()) {
            std::string_view command = text;
            while (command.starts_with(' ') || command.starts_with('\t') || command.starts_with("\xC2\xA0"))
                command.remove_prefix(command.starts_with("\xC2\xA0") ? 2 : 1);
            if (parts.front() == Segment{Segment::Mention,self} && command == "/nsd g1")
                g1.grant(msg,gen,epoch);
        } else if (text == "/nsd p1") p1.grant(msg,gen,epoch);
        else if (text == "/nsd p2") p2.grant(msg,gen,epoch);
    }
    bool consume(const Command& cmd, std::uint64_t gen, std::uint64_t epoch) {
        if (cmd.segments.size() != 1 || cmd.segments.front().kind != Segment::Text) return false;
        const auto& text = cmd.segments.front().value;
        if (cmd.peer.group()) return text == "NS-D g1" && g1.take(gen,epoch);
        return (text == "NS-D p1" && p1.take(gen,epoch)) || (text == "NS-D p2" && p2.take(gen,epoch));
    }
};

// Each command grants one distinct effect, even if the application duplicates
// a request. Only the exact outgoing message produced for /nsx recall is eligible.
struct FeatureCheck {
    TrialRoute mention, direct, group, removable;
    MessageId direct_id{}, group_id{}, recall_id{};
    bool deleted{};
    void observe(const Message& msg, MessageId id, const Config& cfg, std::uint64_t gen, std::uint64_t epoch) {
        if (!cfg.access->users.contains(msg.sender.uin)) return;
        const auto& parts = msg.segments;
        if (!msg.peer.group()) {
            if (!direct.used && parts.size() == 1 && parts[0] == Segment{Segment::Text,"/nsx quote"}) {
                direct_id = id;
                direct.grant(msg,gen,epoch);
            }
            return;
        }
        if (parts.size() != 2 || parts[0] != Segment{Segment::Mention,cfg.self} ||
            parts[1].kind != Segment::Text) return;
        std::string_view text = parts[1].value;
        while (text.starts_with(' ') || text.starts_with('\t') || text.starts_with("\xC2\xA0"))
            text.remove_prefix(text.starts_with("\xC2\xA0") ? 2 : 1);
        if (text == "/nsx at") mention.grant(msg,gen,epoch);
        if (text == "/nsx quote" && !group.used) {
            group_id = id;
            group.grant(msg,gen,epoch);
        }
        if (text == "/nsx recall") removable.grant(msg,gen,epoch);
    }
    static bool is_target(const Command& cmd) {
        return cmd.peer.group() && cmd.segments.size() == 1 &&
               cmd.segments.front() == Segment{Segment::Text,"NS-D RECALL"};
    }
    bool consume(const Command& cmd, const Config& cfg, std::uint64_t gen, std::uint64_t epoch) {
        if (cfg.access->mention_only && (cmd.segments.empty() || cmd.segments.front().kind != Segment::Mention))
            return false;
        if (is_target(cmd)) return removable.take(gen,epoch);
        if (cmd.segments.size() != 2) return false;
        const auto& first = cmd.segments[0];
        const auto& last = cmd.segments[1];
        if (first.kind == Segment::Mention)
            return cmd.peer.group() && cfg.access->users.contains(first.value) &&
                   last == Segment{Segment::Text," NS-D AT"} && mention.take(gen,epoch);
        return first == Segment{Segment::Reply,std::to_string(cmd.peer.group() ? group_id : direct_id)} &&
               last == Segment{Segment::Text,"NS-D QUOTE"} &&
               (cmd.peer.group() ? group : direct).take(gen,epoch);
    }
    bool remove(MessageId id, std::uint64_t gen, std::uint64_t epoch) {
        if (!id || id != recall_id || deleted || gen != removable.connection ||
            epoch != removable.client || TrialRoute::Clock::now() >= removable.until) return false;
        deleted = true;
        return true;
    }
};
} // namespace ns
