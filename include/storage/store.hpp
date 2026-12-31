#pragma once

#include "domain/message.hpp"
#include <array>
#include <memory>
#include <optional>

struct sqlite3;
namespace ns {
struct Saved {
    MessageId id;
    bool inserted;
};
using KeyBytes = std::array<unsigned char,32>;
struct Administrator {
    std::string username;
    KeyBytes salt{}, hash{};
};

// Owned by one database executor. No transaction spans an asynchronous call.
class Store {
public:
    Store(const std::string& file, std::string account, Seconds now, int snapshots = 7, int mappings = 30);
    ~Store();
    const std::string& account() const { return self_; }
    bool require_login() const { return require_login_; }
    void bind(std::string account);
    void unbind();
    std::optional<Administrator> administrator();
    void save_admin(const Administrator& admin, Seconds now, bool create);
    Saved receive(const Message& msg, Seconds now);
    std::optional<Mapping> locate(MessageId id, Seconds now);
    std::optional<Mapping> locate(const Peer& peer, const std::string& native, Seconds now);
    std::optional<Mapping> quoted(const Message& msg, Seconds now);
    std::optional<Message> get(MessageId id, Seconds now);
    std::optional<std::string> private_route(const std::string& uin, Seconds now);
    bool recall(const Peer& peer, const std::string& native, Seconds now, const std::string& op = {});
    bool prepare_recall(const std::string& op, MessageId id, Seconds now);
    void prepare(const std::string& op, const Peer& peer, Seconds now);
    void dispatch(const std::string& op, Seconds now);
    void finish(const std::string& op, bool uncertain, Seconds now);
    MessageId confirm(const std::string& op, const Message& msg, Seconds now);
    void purge(Seconds now);
private:
    Saved insert(const Message& msg, Seconds now, bool recalled);
    void transition(const std::string& op, const char* state, Seconds now);
    std::unique_ptr<sqlite3, int(*)(sqlite3*)> db_;
    std::string self_;
    bool locked_, require_login_{};
    Seconds snapshot_ttl_, map_ttl_;
};
} // namespace ns
