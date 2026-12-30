#include "transport/wire.hpp"
#include <iostream>

namespace ns {
using namespace std::chrono;
namespace io = boost::asio;
Reverse::Reverse(io::io_context& ctx, const Config& cfg)
    : io_(ctx), cfg_(cfg), ssl_(io::ssl::context::tls_client), retry_(ctx), heartbeat_(ctx), backoff_(cfg.retry) {
    if (cfg.endpoint.tls) {
        ssl_.set_default_verify_paths();
        ssl_.set_verify_mode(io::ssl::verify_peer);
    }
}

const char* Reverse::state() const {
    if (connected_) return "connected";
    if (!enabled_) return "waiting_qq";
    if (wire_) return "connecting";
    return auth_failed_ ? "auth_failed" : "backoff";
}

void Reverse::online(bool value) {
    if (enabled_ == value) return;
    enabled_ = value;
    if (!value) retry_.cancel(); // A bound but offline account can still answer get_status.
    else start();
}

void Reverse::stop() {
    enabled_ = false;
    retry_.cancel();
    lost(false);
}

void Reverse::start() {
    if (!enabled_ || wire_) return;
    wire_ = cfg_.endpoint.tls ? tls_wire(io_, cfg_, ssl_) : plain_wire(io_, cfg_);
    const auto gen = ++epoch_;
    wire_->ready = [this, gen] {
        if (epoch_ != gen || !wire_) return;
        if (!enabled_) return lost(false);
        connected_ = true;
        last_beat_ = 0;
        since_ = steady_clock::now();
        enqueue(meta(false));
        pulse();
    };
    wire_->received = [this, gen](std::string data) -> io::awaitable<void> {
        if (generation() == gen) co_await on_frame(std::move(data));
    };
    wire_->failed = [this, gen](bool auth) {
        if (epoch_ == gen && wire_) lost(auth);
    };
    wire_->written = [this, gen] {
        if (generation() != gen) return;
        if (queue_.front().heartbeat) {
            ++sent_beats_;
            last_beat_ = duration_cast<seconds>(system_clock::now().time_since_epoch()).count();
        }
        bytes_ -= queue_.front().payload->size();
        queue_.pop_front();
        if (!queue_.empty()) write();
    };
    wire_->start();
}

void Reverse::lost(bool auth) {
    if (wire_) wire_->cancel();
    wire_.reset();
    heartbeat_.cancel();
    if (connected_ && steady_clock::now() - since_ >= seconds(30)) backoff_ = cfg_.retry;
    connected_ = false;
    queue_.clear();
    bytes_ = slots_ = reserved_ = 0;
    if (!enabled_) return;
    ++failures_;
    auth_failed_ = auth;
    std::cerr << (auth ? "WS authentication rejected, check token\n" : "WS disconnected, retry scheduled\n");
    if (auth) backoff_ = cfg_.retry_max;
    const auto wait = std::uniform_int_distribution<int>(backoff_ * 3 / 4, backoff_)(random_);
    backoff_ = std::min(backoff_ * 2, cfg_.retry_max);
    retry_.expires_after(milliseconds(wait));
    retry_.async_wait([this](auto ec) { if (!ec) start(); });
}

void Reverse::pulse() {
    heartbeat_.expires_after(milliseconds(cfg_.heartbeat));
    heartbeat_.async_wait([this, gen = epoch_](auto ec) {
        if (ec || generation() != gen) return;
        auto frame = meta(true);
        if (!space(frame.size())) return lost(false);
        enqueue(std::move(frame),true);
        ++pulses_;
        pulse();
    });
}

bool Reverse::space(std::size_t bytes) const {
    return bytes <= cfg_.limits.frame && queue_.size() + slots_ < cfg_.limits.items &&
           bytes_ + reserved_ + bytes <= cfg_.limits.bytes;
}

bool Reverse::reserve(std::size_t bytes) {
    if (!connected_ || !space(bytes) || slots_ >= cfg_.limits.items - 2 ||
        reserved_ + bytes > cfg_.limits.bytes - 512) return false;
    reserved_ += bytes;
    ++slots_;
    return true;
}

void Reverse::reply(Generation gen, std::size_t reservation, std::string payload) {
    if (!gen || gen != generation()) return;
    if (reservation) {
        --slots_;
        reserved_ -= reservation;
    }
    if (!space(payload.size())) return lost(false);
    enqueue(std::move(payload));
}

bool Reverse::event(Generation gen, std::string payload) {
    // Leave at least two slots and a quarter of the bytes for control traffic.
    if (!gen || gen != generation() || !space(payload.size()) ||
        queue_.size() + slots_ + 2 >= cfg_.limits.items ||
        bytes_ + reserved_ + payload.size() > cfg_.limits.bytes * 3 / 4) {
        ++dropped_;
        return false;
    }
    enqueue(std::move(payload));
    return true;
}

void Reverse::enqueue(std::string payload, bool heartbeat) {
    bytes_ += payload.size();
    queue_.push_back({std::make_shared<std::string>(std::move(payload)),heartbeat});
    if (queue_.size() == 1) write();
}
void Reverse::write() { wire_->write(queue_.front().payload); }
} // namespace ns
