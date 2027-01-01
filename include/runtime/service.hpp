#pragma once

#include "onebot11/codec.hpp"
#include "qq/bridge.hpp"
#include "runtime/trial.hpp"
#include "runtime/log.hpp"
#include "media/images.hpp"
#include "storage/store.hpp"
#include "transport/reverse.hpp"
#include <boost/asio/thread_pool.hpp>

namespace ns {
Seconds now();
class Service {
public:
    Service(boost::asio::io_context& io, const Config& config, Store& store, const std::string& path);
    ~Service();
    void start();
    void stop();
    RuntimeLog& log() { return log_; }
    bool control_enabled() const;
    bool restricted() const { return !cfg_.access || cfg_.access->validation; }
    bool prepare_stop();
    boost::asio::awaitable<Json> manage(std::string cmd);
    boost::asio::awaitable<void> save_admin(const Administrator& admin, bool create);
    boost::asio::awaitable<std::string> unbind();
    const std::string& account() const { return cfg_.self; }
    bool locked() const { return locked_; }
    bool web_enabled() const { return cfg_.web.enable; }
    std::uint64_t login_page() const { return bridge_.page(); }
    Json login_status() const { return bridge_.status(); }
private:
    using Key = std::pair<Channel, std::string>;
    struct Job {
        ob::Request request;
        Generation gen;
        std::uint64_t client;
        std::size_t size, reservation;
        boost::asio::steady_timer timer;
        bool delivered{}, done{};
        bool readback{}, clock_skew{};
        std::string unknown_reason = "unclassified";
    };
    using Task = std::shared_ptr<Job>;
    boost::asio::io_context& io_;
    Config cfg_;
    const bool locked_;
    Store& store_;
    boost::asio::thread_pool db_{1};
    boost::asio::thread_pool media_{2};
    std::filesystem::path media_dir_;
    RuntimeLog log_;
    Bridge bridge_;
    Reverse ws_;
    boost::asio::steady_timer cleanup_;
    std::string nickname_;
    bool healthy_ = true, stopping_{}, draining_{};
    std::size_t items_{}, bytes_{};
    std::map<Key, std::deque<Task>> sends_;
    using Turn = std::shared_ptr<boost::asio::steady_timer>;
    std::map<Key, std::deque<Turn>> receiving_;
    std::size_t image_events_{}, image_sent_{}, image_failed_{}, image_pending_{};
    std::shared_ptr<media::Batch> batch();
    TrialRoute direct_, group_;
    TextCheck check_;
    FeatureCheck feature_;
    std::size_t notices_{}, recalls_{}, failed_recalls_{}, uncertain_recalls_{}, quotes_{}, unresolved_{}, queries_{};
    TrialRoute& route(const Peer& peer) { return peer.group() ? group_ : direct_; }
    std::size_t members_{}, member_failures_{};
    std::size_t reported_{}, duplicates_{}, confirmed_{}, unknown_{}, rejected_{};
    std::size_t readbacks_{}, skewed_{};
    std::int64_t max_send_ms_{};
    std::string last_unknown_;
    bool permitted(const Peer& peer) const;
    bool login_busy_{};
    bool resetting_{};
    boost::asio::awaitable<void> bind_account(const std::string& account);

    Status state() const;
    void schedule_cleanup();
    void failure();
    boost::asio::awaitable<void> input(std::string frame);
    void incoming(const Json& data, bool recall);
    boost::asio::awaitable<void> ingest(Message msg, bool recall, Generation gen, std::uint64_t epoch,
                                       std::string actor, Deadline end, Turn wait);
    boost::asio::awaitable<std::string> image_event(const Message& msg, MessageId id, Generation gen,
        std::uint64_t epoch, Deadline end, std::string& digest);
    void launch(Task job);
    void complete(Job& job, Error error, Json data = nullptr);
    bool active(const Job& job) const;
    boost::asio::awaitable<Result> execute(Job& job);
    boost::asio::awaitable<Result> profile(Job& job);
    boost::asio::awaitable<Result> send(Job& job);
    boost::asio::awaitable<Result> recall(Job& job);
};
} // namespace ns
