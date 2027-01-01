#include "runtime/service.hpp"
#include "runtime/worker.hpp"
#include <boost/asio/bind_executor.hpp>
#include <boost/asio/co_spawn.hpp>
#include <boost/asio/redirect_error.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/use_awaitable.hpp>
#include <algorithm>
#include <iostream>
#include <sys/stat.h>
#include <unistd.h>

namespace ns {
namespace io = boost::asio;
using namespace std::chrono;
using io::awaitable;
using io::use_awaitable;
namespace {
Result failed(Error e) { return {e, nullptr}; }
Result ok(Json data) { return {Error::Ok, std::move(data)}; }
bool valid_route(const Peer& peer) {
    if (peer.group()) return peer.uin == peer.native;
    return !peer.native.empty() && peer.native.size() <= 256 && peer.native != "0" &&
           peer.native.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-") ==
               std::string::npos;
}
bool effect(Action action) { return action == Action::Send || action == Action::Recall; }
Json permissions(const std::filesystem::path& dir) {
    struct stat info{};
    const bool directory = ::lstat(dir.c_str(), &info) == 0 && S_ISDIR(info.st_mode);
    return {{"owned",directory && info.st_uid == geteuid()},
            {"private",directory && (info.st_mode & 0077) == 0},
            {"accessible",directory && ::access(dir.c_str(),R_OK|W_OK|X_OK) == 0}};
}
bool images(const std::vector<Segment>& parts) {
    return std::any_of(parts.begin(),parts.end(),[](auto& p){ return p.kind == Segment::Image; });
}
bool image_test(const Message& msg, const Config& cfg) {
    if (!cfg.access->users.contains(msg.sender.uin) || msg.time < now()-60 || msg.time > now()+30) return false;
    const auto& p = msg.segments;
    if (p.back().kind != Segment::Image) return false;
    if (p.size() == 1) return true;
    return msg.peer.group() && p.front() == Segment{Segment::Mention,cfg.self} &&
           (p.size() == 2 || (p.size() == 3 && p[1].kind == Segment::Text &&
            (p[1].value == " " || p[1].value == "\xc2\xa0")));
}
} // namespace

Seconds now() { return duration_cast<seconds>(system_clock::now().time_since_epoch()).count(); }

Service::Service(io::io_context& io, const Config& config, Store& store, const std::string& path)
    : io_(io), cfg_(config), locked_(!config.self.empty()), store_(store),
      media_dir_(std::filesystem::path(path).parent_path()/"media"),
      bridge_(io, cfg_, path, log_), ws_(io, cfg_, log_), cleanup_(io) {
    cfg_.self = store_.account();
    if (cfg_.access && cfg_.access->users.contains(cfg_.self)) throw std::runtime_error("invalid access");
    bridge_.require_login(store_.require_login());
    bridge_.bind_account = [this](const std::string& account){ return bind_account(account); };
    if (cfg_.access) media::initialize(media_dir_);
    bridge_.changed = [this](bool mismatch, std::string nickname) {
        if (mismatch || stopping_ || draining_ || bridge_.network_down()) {
            nickname_.clear();
            ws_.stop();
        } else {
            if (bridge_.online()) nickname_ = std::move(nickname);
            ws_.online(bridge_.online());
        }
    };
    bridge_.incoming = [this](const Json& data, bool recall) { incoming(data, recall); };
    ws_.on_frame = [this](std::string s) { return input(std::move(s)); };
    ws_.meta = [this](bool beat) {
        return (beat ? ob::heartbeat(cfg_.self, now(), cfg_.heartbeat, state()) : ob::connect(cfg_.self, now())).dump();
    };
}

Service::~Service() { media_.join(); }

awaitable<void> Service::bind_account(const std::string& account) {
    if (!healthy_ || stopping_ || resetting_ || locked_) throw std::runtime_error("binding unavailable");
    try {
        co_await on_worker(db_,[&]{ store_.bind(account); });
        cfg_.self = account;
        log_.info("QQ","首次登录已绑定账号");
    } catch (...) { failure(); throw; }
}

awaitable<void> Service::save_admin(const Administrator& admin, bool create) {
    co_await on_worker(db_,[&]{ store_.save_admin(admin,now(),create); });
}

awaitable<std::string> Service::unbind() {
    if (locked_) co_return "account_locked";
    if (cfg_.self.empty()) co_return "not_bound";
    if (!healthy_ || stopping_ || resetting_ || items_ || login_busy_ || !bridge_.begin_reset())
        co_return "busy";
    resetting_ = true;
    try {
        co_await on_worker(db_,[this]{ store_.unbind(); });
        cfg_.self.clear();
        log_.clear_messages();
        log_.info("QQ","账号已解绑，等待重新登录");
        co_await bridge_.finish_reset();
        resetting_ = false;
    } catch (...) { failure(); throw; } // Stay fenced off until a clean restart.
    co_return "";
}

std::shared_ptr<media::Batch> Service::batch() {
    // Keep the slot through the native acknowledgement, even if the WS
    // request has timed out. The last reference is owned by the I/O coroutine.
    ++image_pending_;
    return {new media::Batch(media_dir_),[this](media::Batch* b) {
        --image_pending_;
        io::post(media_,[owned = std::unique_ptr<media::Batch>(b)] {});
    }};
}

void Service::start() {
    log_.info("Core","核心服务已启动，状态库已打开");
    if (cfg_.token.empty()) log_.info("OneBot","等待配置 OneBot 令牌");
    else log_.info("OneBot","等待 QQ 身份核验");
    bridge_.start();
    schedule_cleanup();
}
bool Service::control_enabled() const {
    const auto* client = std::getenv("NS_QQ_CLIENT");
    return client && std::string_view(client)=="1" && cfg_.access && !cfg_.access->validation;
}
bool Service::prepare_stop() {
    if (draining_ || stopping_ || resetting_ || items_ || login_busy_ || bridge_.binding()) return false;
    draining_ = true;
    ws_.stop();
    return true;
}
void Service::stop() {
    stopping_ = true;
    log_.info("Core","正在关闭核心服务");
    cleanup_.cancel();
    ws_.stop();
    bridge_.stop();
}
Status Service::state() const {
    return {bridge_.online(), bridge_.online() && healthy_ && ws_.generation() &&
            (!cfg_.access || !cfg_.access->empty()) &&
            bridge_.supports("message.receive") && bridge_.supports("message.send")};
}

bool Service::permitted(const Peer& peer) const {
    if (!cfg_.access) return true;
    return (peer.group() || peer.uin != cfg_.self) && cfg_.access->allows(peer.group(), peer.uin);
}

awaitable<Json> Service::manage(std::string cmd) {
    if (cmd == "status" || cmd == "doctor") {
        Json directories;
        if (cmd == "doctor") {
            directories = co_await on_worker(db_,[this] {
                Json checks{{"runtime",permissions(media_dir_.parent_path())},
                            {"state",permissions(std::filesystem::path(cfg_.database).parent_path())}};
                if (cfg_.access && std::getenv("NS_QQ_CLIENT"))
                    checks["profile"] = permissions("/home/probe/.config/QQ");
                return checks;
            });
        }
        auto out = bridge_.status();
        out["webuiEnabled"] = cfg_.web.enable;
        out.update({{"live",!stopping_},{"ready",state().good},{"wsGeneration",ws_.generation()},
                    {"wsState",ws_.state()},{"wsFailures",ws_.failures()},{"heartbeatsQueued",ws_.pulses()},
                    {"heartbeatsWritten",ws_.sent_beats()},{"lastHeartbeatAt",ws_.last_beat()},
                    {"memberQueries",members_},{"memberFailures",member_failures_}});
        out["storageHealthy"] = healthy_;
        out["capabilities"] = bridge_.capabilities();
        out["work"] = {{"items",items_},{"bytes",bytes_},{"droppedEvents",ws_.dropped()},
                       {"wsItems",ws_.queued()},{"wsBytes",ws_.queued_bytes()}};
        out["reason"] = stopping_ ? "stopping" : !healthy_ ? "storage_error" :
            !bridge_.online() ? out.at("state").get<std::string>() :
            !ws_.generation() ? ws_.state() :
            cfg_.access && cfg_.access->empty() ? "no_conversations" :
            !state().good ? "missing_capability" : "ready";
        if (cfg_.trial) {
            auto summary = [](const TrialRoute& r) {
                return Json{{"reported",r.reported},{"send",r.outcome}};
            };
            out["private"] = summary(direct_);
            out["group"] = summary(group_);
        }
        out["mode"] = cfg_.access ? "client" : cfg_.trial ? "trial" : "core";
        if (cfg_.access) {
            const auto& rule = *cfg_.access;
            out["access"] = {{"validation",rule.validation},{"loginOnly",rule.login_only},{"features",rule.features},
                             {"mentionOnly",rule.mention_only},{"images",rule.images},
                             {"allowAllPrivate",rule.all_private},{"allowAllGroups",rule.all_groups},
                             {"privateCount",rule.users.size()},{"groupCount",rule.groups.size()}};
            out["messages"] = {{"reported",reported_},{"duplicates",duplicates_},{"confirmed",confirmed_},
                               {"unknown",unknown_},{"rejected",rejected_}};
        }
        if (cmd == "doctor") {
            out["version"] = NS_VERSION;
            out["directories"] = std::move(directories);
            out["missingCapabilities"] = Json::array();
            for (auto& [name,supported] : out.at("capabilities").items()) {
                if (supported == false && name != "session.info" && name != "user.get" &&
                    (bridge_.online() || name.starts_with("session."))) out["missingCapabilities"].push_back(name);
            }
            out["recalls"] = {{"confirmed",recalls_},{"failed",failed_recalls_},
                               {"unknown",uncertain_recalls_},{"notices",notices_}};
            out["incomingReplies"] = quotes_;
            out["unresolvedReplies"] = unresolved_;
            out["snapshotHits"] = queries_;
            out["sendReceipts"] = {{"readback",readbacks_},{"clockSkew",skewed_},
                                   {"maxSendMs",max_send_ms_},{"lastUnknown",last_unknown_}};
            out["images"] = {{"reported",image_events_},{"confirmed",image_sent_},
                             {"failed",image_failed_},{"pending",image_pending_}};
        }
        co_return out;
    }
    const bool qr = cmd == "login";
    Json rejected{{"error","unavailable"}};
    if (stopping_ || draining_ || login_busy_ || !bridge_.login_ready(cmd))
        co_return rejected;
    const auto page = bridge_.page();
    const std::string id = nonce(), name = qr ? "session.qr" :
        cmd == "refresh-login" ? "session.refresh" : "session.continue";
    const auto data = Json::object();
    bool delivered = false;
    login_busy_ = true;
    struct Reset { bool& busy; ~Reset() { busy = false; } } reset{login_busy_};
    auto result = co_await bridge_.call(id, name, data, steady_clock::now() + seconds(5),
                                       [this,page,&cmd] { return !stopping_ && page == bridge_.page() &&
                                                                 bridge_.login_ready(cmd); }, delivered);
    if (result.error == Error::Uncertain && !qr) co_return Json{{"error","outcome_unknown"}};
    if (result.error != Error::Ok) co_return rejected;
    Json out{{"outcome","confirmed"}};
    if (qr) {
        if (page != bridge_.page() || !bridge_.login_ready(cmd) ||
            !result.data.contains("png") || !result.data["png"].is_string() ||
            result.data["png"].get_ref<const std::string&>().size() > 256*1024)
            co_return rejected;
        out["png"] = std::move(result.data["png"]);
    }
    co_return out;
}
void Service::failure() {
    if (healthy_) log_.error("Storage","状态库不可用，请检查存储后重启");
    healthy_ = false;
}
void Service::schedule_cleanup() {
    cleanup_.expires_after(minutes(1));
    cleanup_.async_wait([this](auto ec) {
        if (ec) return;
        log_.expire();
        io::co_spawn(db_, invoke_worker([this] { store_.purge(now()); }),
            io::bind_executor(io_, [this](std::exception_ptr e) {
                if (e) failure();
                if (!stopping_) schedule_cleanup();
            }));
    });
}

void Service::incoming(const Json& data, bool recall) {
    if (!healthy_ || draining_ || stopping_) return;
    auto size = data.dump().size();
    if (items_ >= cfg_.limits.items || bytes_ + size > cfg_.limits.bytes) {
        log_.warn("Core","入站事件队列已满");
        if (recall) failure(); // do not serve a possibly withdrawn snapshot
        return;
    }
    Message msg;
    try { msg = incoming_message(data, cfg_.self, recall); }
    catch (const std::exception&) { return; }
    if (!permitted(msg.peer)) return;
    if (cfg_.access && !recall && (msg.sender.uin == cfg_.self || !valid_route(msg.peer))) return;
    if (cfg_.trial && !recall && !route(msg.peer).accepts(cfg_, msg, now())) return;
    if (!recall && cfg_.access && cfg_.access->images &&
        (!image_test(msg,cfg_) || route(msg.peer).used)) return;
    for (const auto& part : msg.segments) {
        if (part.kind != Segment::Image) continue;
        size += 4*((part.bytes+2)/3);
        if (!cfg_.access || (cfg_.access->validation && !cfg_.access->images) ||
            !bridge_.supports("image.receive") || part.bytes > cfg_.limits.image_bytes ||
            size > cfg_.limits.frame || bytes_ + size > cfg_.limits.bytes) {
            ++image_failed_;
            return;
        }
    }
    std::string actor;
    if (recall && data.contains("operatorUin") && data["operatorUin"].is_string()) {
        try {
            number(data["operatorUin"].get_ref<const std::string&>());
            actor = data["operatorUin"];
        } catch (const std::invalid_argument&) {} // Still invalidate the snapshot.
    }
    ++items_;
    bytes_ += size;
    // Preserve per-peer order while downloads run. Recalls must bypass the
    // queue to invalidate a message even while its image is being fetched.
    const Key key{msg.peer.channel,msg.peer.uin};
    const auto end = steady_clock::now()+milliseconds(cfg_.limits.image_ms);
    Turn wait;
    if (!recall) {
        auto& queue = receiving_[key];
        queue.push_back(std::make_shared<io::steady_timer>(io_,Deadline::max()));
        if (queue.size() > 1) wait = queue.back();
    }
    io::co_spawn(io_, ingest(std::move(msg), recall, ws_.generation(), bridge_.epoch(), std::move(actor),
                             end,std::move(wait)),
        [this, size, key, recall](std::exception_ptr e) {
            --items_;
            bytes_ -= size;
            if (!recall) {
                auto it = receiving_.find(key);
                it->second.pop_front();
                if (it->second.empty()) receiving_.erase(it);
                else it->second.front()->expires_at(steady_clock::now());
            }
            if (e) failure();
        });
}

awaitable<void> Service::ingest(Message msg, bool recall, Generation gen, std::uint64_t epoch, std::string actor,
                                Deadline end, Turn wait) {
    if (wait) {
        boost::system::error_code ec;
        co_await wait->async_wait(io::redirect_error(use_awaitable,ec));
        if (stopping_ || !healthy_ || epoch != bridge_.epoch()) co_return;
    }
    if (recall) {
        const auto id = co_await on_worker(db_, [&]() -> MessageId {
            auto old = store_.locate(msg.peer,msg.native_id,now());
            if (old && old->outgoing) msg.sender.uin = cfg_.self;
            else if (old && msg.sender.uin.empty()) {
                if (auto prior = store_.get(old->id,now())) msg.sender.uin = prior->sender.uin;
            }
            const bool changed = store_.recall(msg.peer,msg.native_id,now());
            return changed && old ? old->id : 0;
        });
        if (id) {
            log_.forget(id);
            log_.info("QQ","收到撤回通知");
        }
        if (id && epoch == bridge_.epoch() && !actor.empty() && !msg.sender.uin.empty()) {
            if (ws_.event(gen, ob::recalled(cfg_.self,now(),msg.peer,id,msg.sender.uin,actor).dump())) ++notices_;
        }
        co_return;
    }
    auto saved = co_await on_worker(db_, [&]() -> Saved {
        auto& first = msg.segments.front();
        if (first.kind == Segment::Reply) {
            auto target = store_.quoted(msg,now());
            if (!target || target->recalled) return {};
            first.value = std::to_string(target->id);
        }
        return store_.receive(msg, now());
    });
    if (!saved.inserted) {
        if (saved.id) ++duplicates_;
        else if (msg.segments.front().kind == Segment::Reply) ++unresolved_;
        co_return;
    }
    if (msg.sender.uin == cfg_.self || epoch != bridge_.epoch()) co_return;
    log_.message(saved.id,false,msg,cfg_.web.enable && control_enabled());
    const bool has_image = images(msg.segments);
    std::string payload, digest;
    if (has_image) {
        if (image_pending_ < 8 && gen && gen == ws_.generation() && steady_clock::now() < end) {
            try { payload = co_await image_event(msg,saved.id,gen,epoch,end,digest); }
            catch (Error) {} // Rejected media must not poison storage health.
        }
        if (payload.empty() || epoch != bridge_.epoch() || steady_clock::now() >= end) {
            ++image_failed_;
            log_.warn("OneBot","图片消息未能上报");
            co_return;
        }
    } else payload = ob::message(cfg_.self,saved.id,msg).dump();
    const bool queued = ws_.event(gen,std::move(payload));
    if (queued && has_image) ++image_events_;
    if (queued) ++reported_;
    if (queued && msg.segments.front().kind == Segment::Reply) ++quotes_;
    if (queued && cfg_.trial) route(msg.peer).grant(msg, gen, epoch);
    if (queued && cfg_.access && cfg_.access->validation) {
        if (cfg_.access->images) {
            auto& grant = route(msg.peer);
            grant.grant(msg,gen,epoch);
            grant.source = std::move(digest);
        } else if (cfg_.access->features) feature_.observe(msg,saved.id,cfg_,gen,epoch);
        else check_.observe(msg,cfg_.self,gen,epoch);
    }
}

awaitable<std::string> Service::image_event(const Message& msg, MessageId id, Generation gen,
                                             std::uint64_t epoch, Deadline end, std::string& digest) {
    auto files = batch();
    Json parts = Json::array();
    for (const auto& part : msg.segments) {
        if (part.kind == Segment::Image)
            parts.push_back({{"elementId",part.value},{"handle",files->allocate("bin")},{"bytes",part.bytes}});
    }
    Json request{{"nativeId",msg.native_id},{"images",std::move(parts)},
                 {"peer",{{"kind",msg.peer.group() ? "group" : "private"},
                          {"targetUin",msg.peer.uin},{"nativePeerId",msg.peer.native}}}};
    const auto valid = [&] {
        return !stopping_ && healthy_ && gen == ws_.generation() && epoch == bridge_.epoch() &&
               bridge_.online() && steady_clock::now() < end;
    };
    const std::string op = nonce(), name = "image.receive";
    bool delivered = false;
    auto r = co_await bridge_.call(op,name,request,end,valid,delivered);
    if (!valid() || r.error != Error::Ok || r.data["nativeId"] != msg.native_id || r.data["peer"] != request["peer"])
        co_return std::string{};
    auto payload = co_await on_worker(media_,[&] {
        auto event = ob::message(cfg_.self,id,msg);
        std::size_t index{};
        for (std::size_t i=0; i<msg.segments.size(); ++i) {
            const auto& s = msg.segments[i];
            if (s.kind != Segment::Image) continue;
            auto bytes = files->read(index++,s.bytes);
            auto info = media::inspect(bytes);
            if (cfg_.access->images) digest = media::digest(bytes);
            auto& data = event["message"][i]["data"];
            data["file"] = std::to_string(id) + "-" + std::to_string(index) + "." + info.extension;
            data["url"] = std::string(info.extension == "png" ? "data:image/png;base64," :
                                     "data:image/jpeg;base64,") + media::encode(bytes);
        }
        return event.dump();
    });
    if (!valid() || payload.size() > cfg_.limits.frame) co_return std::string{};
    const auto current = co_await on_worker(db_,[&] { return store_.locate(id,now()); });
    if (!current || current->recalled || !valid()) co_return std::string{};
    co_return payload;
}

awaitable<void> Service::input(std::string frame) {
    const auto start = steady_clock::now();
    const auto gen = ws_.generation();
    const auto epoch = bridge_.epoch();
    const auto size = frame.size();
    ob::Request req;
    if (size > 65536) {
        const auto self = cfg_.self;
        req = co_await on_worker(media_,[&]{ return ob::decode(frame,self); });
        if (gen != ws_.generation()) co_return;
        if (epoch != bridge_.epoch()) req.error = Error::Unavailable;
    } else req = ob::decode(frame,cfg_.self);
    const auto reservation = req.echo.size() + 128;
    if (req.error != Error::Ok || items_ >= cfg_.limits.items || bytes_ + size > cfg_.limits.bytes ||
        !ws_.reserve(reservation)) {
        ws_.reply(gen, 0, ob::response(req, req.error == Error::Ok ? Error::Busy : req.error));
        co_return;
    }
    const bool sending = req.command.action == Action::Send;
    const auto allowed = [&] {
        if (!permitted(req.command.peer)) return false;
        if (!cfg_.access || !cfg_.access->validation) return true;
        if (!bridge_.online()) return false;
        if (cfg_.access->images)
            return req.command.segments.size() == 1 && images(req.command.segments) && !route(req.command.peer).used;
        return cfg_.access->features ? feature_.consume(req.command,cfg_,gen,bridge_.epoch()) :
                                       check_.consume(req.command,gen,bridge_.epoch());
    };
    if (sending && !allowed()) {
        ++rejected_;
        log_.warn("OneBot","发送请求不在允许范围内");
        ws_.reply(gen, reservation, ob::response(req, Error::Unsupported));
        co_return;
    }
    if (sending && cfg_.trial && (!bridge_.online() ||
        !route(req.command.peer).consume(cfg_, req.command, gen, bridge_.epoch()))) {
        ws_.reply(gen, reservation, ob::response(req, Error::Unsupported));
        co_return;
    }
    ++items_;
    bytes_ += size;
    const bool mutating = effect(req.command.action);
    auto end = start + milliseconds(images(req.command.segments) ? cfg_.limits.image_ms :
                                    mutating ? cfg_.limits.send_ms : cfg_.limits.query_ms);
    auto job = std::make_shared<Job>(Job{std::move(req), gen, bridge_.epoch(), size, reservation,
                                          io::steady_timer(io_, end)});
    job->timer.async_wait([this, job, mutating](auto ec) {
        if (!ec) complete(*job, mutating && job->delivered ? Error::Uncertain : Error::Busy);
    });
    if (sending) {
        auto& peer = job->request.command.peer;
        auto& queue = sends_[{peer.channel, peer.uin}];
        queue.push_back(job);
        if (queue.size() > 1) co_return;
    }
    launch(job);
}

void Service::launch(Task job) {
    io::co_spawn(io_, execute(*job), [this, job](std::exception_ptr e, Result result) {
        const auto& cmd = job->request.command;
        if (e) {
            failure();
            result = failed(effect(cmd.action) && job->delivered ? Error::Uncertain : Error::Unavailable);
        }
        complete(*job, result.error, std::move(result.data));
        --items_;
        bytes_ -= job->size;
        if (cmd.action == Action::Send) {
            auto it = sends_.find({cmd.peer.channel, cmd.peer.uin});
            it->second.pop_front();
            if (it->second.empty()) sends_.erase(it);
            else launch(it->second.front());
        }
    });
}

void Service::complete(Job& job, Error error, Json data) {
    if (job.done) return;
    job.done = true;
    job.timer.cancel();
    const auto& cmd = job.request.command;
    if (cmd.action == Action::Recall) {
        if (error == Error::Ok) ++recalls_;
        else if (error == Error::Uncertain) ++uncertain_recalls_;
        else ++failed_recalls_;
    }
    if (cmd.action == Action::Get && error == Error::Ok) ++queries_;
    if (cmd.action == Action::Member) {
        ++members_;
        if (error != Error::Ok) ++member_failures_;
    }
    if (cmd.action == Action::Send) {
        if (images(cmd.segments) && error == Error::Ok) ++image_sent_;
        if (error == Error::Ok) {
            ++confirmed_;
            if (job.readback) ++readbacks_;
            if (job.clock_skew) ++skewed_;
            if (!images(cmd.segments)) {
                const auto start = job.timer.expiry() - milliseconds(cfg_.limits.send_ms);
                const auto elapsed = duration_cast<milliseconds>(steady_clock::now()-start).count();
                max_send_ms_ = std::max<std::int64_t>(max_send_ms_, elapsed);
            }
        } else if (error == Error::Uncertain) {
            ++unknown_;
            log_.warn("QQ","消息发送结果未知，请核对后再操作");
            last_unknown_ = job.unknown_reason;
        } else {
            ++rejected_;
            log_.warn("QQ","消息发送失败");
        }
    }
    if (cfg_.trial && cmd.action == Action::Send)
        route(cmd.peer).outcome = error == Error::Ok ? "confirmed" :
                                  error == Error::Uncertain ? "unknown" : "rejected";
    auto payload = ob::response(job.request, error, std::move(data));
    if (payload.size() > cfg_.limits.frame) payload = ob::response(job.request, Error::Busy);
    ws_.reply(job.gen, job.reservation, std::move(payload));
}

bool Service::active(const Job& job) const {
    return !job.done && job.gen == ws_.generation() && job.client == bridge_.epoch() &&
           bridge_.online() && healthy_ && steady_clock::now() < job.timer.expiry();
}

awaitable<Result> Service::execute(Job& job) {
    const auto& cmd = job.request.command;
    if (job.done || job.gen != ws_.generation()) co_return failed(Error::Busy);
    if (cmd.action == Action::Status) co_return ok(ob::status(state()));
    if (cmd.action == Action::Version) {
        Json version{{"app_name","NapSakuraneko"},{"app_version",NS_VERSION},{"protocol_version","v11"}};
        if (cfg_.access && cfg_.access->features) version["ns_feature_test"] = true;
        if (cfg_.access && cfg_.access->images) version["ns_image_test"] = true;
        co_return ok(std::move(version));
    }
    if (cmd.action == Action::Login && active(job) && bridge_.supports("session.info")) {
        const std::string id = nonce(), capability = "session.info";
        const auto data = Json::object();
        auto result = co_await bridge_.call(id, capability, data, job.timer.expiry(),
                                            [&] { return active(job); }, job.delivered);
        if (result.error != Error::Ok)
            co_return failed(result.error == Error::Uncertain ? Error::Busy : result.error);
        if (!result.data.contains("uin") || result.data.at("uin") != cfg_.self) {
            ws_.stop();
            co_return failed(Error::Unavailable);
        }
        if (result.data.contains("nickname") && result.data.at("nickname").is_string())
            nickname_ = result.data.at("nickname").get<std::string>();
    }
    if (cmd.action == Action::Login)
        co_return ok({{"user_id",number(cfg_.self)},{"nickname",nickname_}});
    if (!healthy_) co_return failed(Error::Unavailable);
    if (cmd.action == Action::Get) {
        auto msg = co_await on_worker(db_, [&] { return store_.get(cmd.id, now()); });
        if (!msg || !permitted(msg->peer)) co_return failed(Error::Missing);
        co_return ok(ob::message(cfg_.self, cmd.id, *msg, true));
    }
    if (!active(job)) co_return failed(Error::Unavailable);
    if (cmd.action == Action::Send) co_return co_await send(job);
    if (cmd.action == Action::Recall) co_return co_await recall(job);
    co_return co_await profile(job);
}

awaitable<Result> Service::profile(Job& job) {
    const auto& cmd = job.request.command;
    const bool member = cmd.action == Action::Member;
    if (cfg_.access && cfg_.access->validation && cmd.user != cfg_.self &&
        !cfg_.access->users.contains(cmd.user)) co_return failed(Error::Unsupported);
    if (cfg_.access && (member ? !permitted(cmd.peer) :
            cmd.user != cfg_.self && !cfg_.access->allows(false, cmd.user))) co_return failed(Error::Unsupported);
    const std::string capability = member ? "member.get" : "user.get";
    if (!bridge_.supports(capability)) co_return failed(Error::Unsupported);
    Json data{{"userUin",cmd.user},{"noCache",cmd.no_cache}};
    if (member) data["groupUin"] = cmd.peer.uin;
    const auto id = nonce();
    auto result = co_await bridge_.call(id, capability, data, job.timer.expiry(),
                                        [&] { return active(job); }, job.delivered);
    if (result.error == Error::Uncertain) co_return failed(Error::Busy);
    if (result.error != Error::Ok) co_return result;
    try {
        const auto& j = result.data;
        if (j.at("userUin") != cmd.user || (member && j.at("groupUin") != cmd.peer.uin))
            co_return failed(Error::Unsupported);
        Json out{{"user_id",number(cmd.user)},{"nickname",j.at("nickname").get<std::string>()},
                 {"sex",j.value("sex","unknown")},{"age",j.value("age",0)}};
        if (member) {
            out.update({{"group_id",number(cmd.peer.uin)},{"card",j.value("card","")},{"area",j.value("area","")},
                        {"role",j.value("role","member")},{"level",j.value("level","")},
                        {"join_time",j.value("joinTime",0LL)},{"last_sent_time",j.value("lastSentTime",0LL)},
                        {"title",j.value("title","")},{"title_expire_time",j.value("titleExpireTime",0LL)},
                        {"unfriendly",j.value("unfriendly",false)},{"card_changeable",j.value("cardChangeable",false)}});
        }
        co_return ok(std::move(out));
    } catch (const Json::exception&) { co_return failed(Error::Unsupported); }
}

awaitable<Result> Service::send(Job& job) {
    const auto& cmd = job.request.command;
    if (!bridge_.supports("message.send")) co_return failed(Error::Unsupported);
    const bool has_image = images(cmd.segments);
    if (has_image && (!cfg_.access || !bridge_.supports("image.send"))) co_return failed(Error::Unsupported);
    Peer destination = cmd.peer;
    if (cfg_.access) {
        if (std::any_of(cmd.segments.begin(), cmd.segments.end(), [this](const auto& part) {
                return (part.kind == Segment::Mention && !bridge_.supports("mention.send")) ||
                       (part.kind == Segment::Reply && !bridge_.supports("reply.send")) ||
                       (part.kind != Segment::Image && part.value.find('\0') != std::string::npos);
            })) co_return failed(Error::Unsupported);
        if (cmd.peer.group()) destination.native = cmd.peer.uin;
        else {
            auto peer = co_await on_worker(db_, [&] { return store_.private_route(cmd.peer.uin, now()); });
            if (!peer) co_return failed(Error::Missing);
            destination.native = std::move(*peer);
        }
        if (!valid_route(destination)) co_return failed(Error::Missing);
    }
    std::string target;
    if (cmd.segments.front().kind == Segment::Reply) {
        auto id = static_cast<MessageId>(number(cmd.segments.front().value));
        auto m = co_await on_worker(db_, [&] { return store_.locate(id, now()); });
        if (!m || m->recalled || !m->peer.same(cmd.peer)) co_return failed(Error::Missing);
        target = m->native_id;
    }
    auto data = send_data(cmd, target);
    std::shared_ptr<media::Batch> files;
    if (has_image) {
        if (!active(job) || image_pending_ >= 8) co_return failed(Error::Busy);
        files = batch();
        std::string digest;
        try {
            co_await on_worker(media_,[&] {
                for (std::size_t i=0; i<cmd.segments.size(); ++i) {
                    const auto& part = cmd.segments[i];
                    if (part.kind != Segment::Image) continue;
                    auto bytes = media::decode(part.value,cfg_.limits.image_bytes);
                    auto info = media::inspect(bytes);
                    if (cfg_.access->images) digest = media::digest(bytes);
                    data["segments"][i].update({{"handle",files->write(bytes,info)},{"bytes",bytes.size()},
                                                {"width",info.width},{"height",info.height}});
                }
            });
        } catch (Error error) {
            co_return failed(error);
        }
        if (!active(job)) co_return failed(Error::Busy);
        auto& grant = route(cmd.peer);
        if (cfg_.access->images && (digest != grant.source || !grant.take(job.gen,job.client)))
            co_return failed(Error::Unsupported);
    }
    if (cfg_.access) data["peer"]["nativePeerId"] = destination.native;
    if (cfg_.trial) data["sourceId"] = route(cmd.peer).source;
    if (data.dump().size() + 256 > max_frame) co_return failed(Error::Invalid);
    if (!active(job)) co_return failed(Error::Unavailable);
    const auto op = nonce();
    co_await on_worker(db_, [&] { store_.prepare(op, cmd.peer, now()); });
    if (active(job)) co_await on_worker(db_, [&] { store_.dispatch(op, now()); });
    const std::string name = "message.send";
    auto result = co_await bridge_.call(op, name, data, job.timer.expiry(), [&] { return active(job); }, job.delivered);
    // The bridge parser only retains known reason codes, never native errors.
    if (result.error == Error::Uncertain && result.data.contains("reason"))
        job.unknown_reason = result.data.at("reason").get<std::string>();
    Message msg{cmd.peer, {}, now(), {cfg_.self, nickname_, {}, {}}, {}};
    for (auto& part : cmd.segments) {
        if (part.kind == Segment::Image) msg.segments.push_back({Segment::Image,{}});
        else msg.segments.push_back(part);
    }
    if (result.error == Error::Ok) {
        try {
            const auto& ack = result.data;
            job.readback = ack.value("readback",false);
            job.clock_skew = ack.value("clockSkew",false);
            msg.native_id = ack.at("nativeId").get<std::string>();
            if (msg.native_id.empty() || msg.native_id.size() > 256 ||
                (cfg_.access && (!ack.value("selfEcho",false) || ack.at("nativePeerId") != destination.native ||
                  ack.at("senderUin") != cfg_.self || ack.at("peer").at("targetUin") != cmd.peer.uin ||
                  ack.at("peer").at("kind") != (cmd.peer.group() ? "group" : "private"))) ||
                (cfg_.trial && (!ack.value("selfEcho",false) || msg.native_id == route(cmd.peer).source)) ||
                (ack.contains("senderUin") && ack.at("senderUin") != cfg_.self) ||
                (ack.contains("peer") && (ack.at("peer").at("targetUin") != cmd.peer.uin ||
                  ack.at("peer").at("kind") != (cmd.peer.group() ? "group" : "private"))))
                result.error = Error::Uncertain;
            msg.sender.card = ack.value("card","");
            msg.sender.role = ack.value("role","");
            msg.peer.native = ack.value("nativePeerId","");
            msg.sequence = ack.value("sequence","");
            if (msg.sequence.size() > 32) result.error = Error::Uncertain;
            if (ack.contains("time")) {
                const auto& t = ack.at("time");
                msg.time = number(t.is_string() ? t.get<std::string>() : t.dump());
            }
        } catch (const std::exception&) { result.error = Error::Uncertain; }
    }
    if (result.error != Error::Ok) {
        co_await on_worker(db_, [&] { store_.finish(op, result.error == Error::Uncertain, now()); });
        co_return failed(result.error);
    }
    auto id = co_await on_worker(db_, [&] { return store_.confirm(op, msg, now()); });
    if (!job.done) log_.message(id,true,msg,cfg_.web.enable && control_enabled());
    if (cfg_.access && cfg_.access->features && FeatureCheck::is_target(cmd) && active(job))
        feature_.recall_id = id;
    co_return ok({{"message_id",id}});
}

awaitable<Result> Service::recall(Job& job) {
    const auto id = job.request.command.id;
    if (cfg_.trial || !bridge_.supports("message.recall")) co_return failed(Error::Unsupported);
    auto m = co_await on_worker(db_, [&] { return store_.locate(id,now()); });
    if (!m || m->recalled || !permitted(m->peer)) co_return failed(Error::Missing);
    if (!m->outgoing || (cfg_.access && !valid_route(m->peer))) co_return failed(Error::Unsupported);
    if (!active(job)) co_return failed(Error::Unavailable);
    if (cfg_.access && cfg_.access->validation &&
        (!cfg_.access->features || cfg_.access->mention_only ||
         !feature_.remove(id,job.gen,job.client))) co_return failed(Error::Unsupported);

    const auto op = nonce();
    if (!(co_await on_worker(db_, [&] { return store_.prepare_recall(op,id,now()); })))
        co_return failed(Error::Busy);
    if (active(job)) co_await on_worker(db_, [&] { store_.dispatch(op,now()); });
    const std::string name = "message.recall";
    Json data{{"nativeId",m->native_id},{"peer",{{"kind",m->peer.group() ? "group" : "private"},
              {"targetUin",m->peer.uin},{"nativePeerId",m->peer.native}}}};
    auto r = co_await bridge_.call(op,name,data,job.timer.expiry(),[&]{ return active(job); },job.delivered);
    if (r.error == Error::Ok && (r.data.find("nativeId") == r.data.end() ||
        r.data["nativeId"] != m->native_id || r.data["peer"] != data["peer"] ||
        r.data["operatorUin"] != cfg_.self || r.data["observed"] != true)) r.error = Error::Uncertain;
    if (r.error != Error::Ok) {
        co_await on_worker(db_, [&] { store_.finish(op,r.error == Error::Uncertain,now()); });
        co_return failed(r.error);
    }
    bool first = co_await on_worker(db_, [&] { return store_.recall(m->peer,m->native_id,now(),op); });
    log_.forget(id);
    if (first) log_.info("QQ","消息撤回已确认");
    if (first && job.client == bridge_.epoch() &&
        ws_.event(job.gen,ob::recalled(cfg_.self,now(),m->peer,id,cfg_.self,cfg_.self).dump())) ++notices_;
    co_return ok(nullptr);
}
} // namespace ns
