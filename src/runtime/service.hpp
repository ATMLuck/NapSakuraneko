#pragma once

#include "onebot11/codec.hpp"
#include "qq/bridge.hpp"
#include "runtime/trial.hpp"
#include "storage/store.hpp"
#include "transport/reverse.hpp"
#include <boost/asio/thread_pool.hpp>

namespace ns {
Seconds now();
class Service {
public:
    Service(boost::asio::io_context& io, const Config& config, Store& store, const std::string& path);
    void start();
    void stop();
    boost::asio::awaitable<Json> manage(std::string cmd);
private:
    using Key = std::pair<Channel, std::string>;
    struct Job {
        ob::Request request;
        Generation gen;
        std::uint64_t client;
        std::size_t size, reservation;
        boost::asio::steady_timer timer;
        bool delivered{}, done{};
    };
    using Task = std::shared_ptr<Job>;
    boost::asio::io_context& io_;
    const Config& cfg_;
    Store& store_;
    boost::asio::thread_pool db_{1};
    Bridge bridge_;
    Reverse ws_;
    boost::asio::steady_timer cleanup_;
    std::string nickname_;
    bool healthy_ = true, stopping_{};
    std::size_t items_{}, bytes_{};
    std::map<Key, std::deque<Task>> sends_;
    TrialRoute direct_, group_;
    TextCheck check_;
    FeatureCheck feature_;
    std::size_t notices_{}, recalls_{}, failed_recalls_{}, uncertain_recalls_{}, quotes_{}, unresolved_{}, queries_{};
    TrialRoute& route(const Peer& peer) { return peer.group() ? group_ : direct_; }
    std::size_t members_{}, member_failures_{};
    std::size_t reported_{}, duplicates_{}, confirmed_{}, unknown_{}, rejected_{};
    bool permitted(const Peer& peer) const;
    bool login_busy_{};

    Status state() const;
    void schedule_cleanup();
    void failure();
    void input(std::string frame);
    void incoming(const Json& data, bool recall);
    boost::asio::awaitable<void> ingest(Message msg, bool recall, Generation gen, std::uint64_t epoch,
                                       std::string actor);
    void launch(Task job);
    void complete(Job& job, Error error, Json data = nullptr);
    bool active(const Job& job) const;
    boost::asio::awaitable<Result> execute(Job& job);
    boost::asio::awaitable<Result> profile(Job& job);
    boost::asio::awaitable<Result> send(Job& job);
    boost::asio::awaitable<Result> recall(Job& job);
};
} // namespace ns
