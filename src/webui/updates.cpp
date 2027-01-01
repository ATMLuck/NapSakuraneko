#include "webui/updates.hpp"
#include "onebot11/codec.hpp"
#include <boost/asio/co_spawn.hpp>
#include <boost/asio/redirect_error.hpp>
#include <boost/asio/use_awaitable.hpp>
#include <algorithm>
#include <array>
#include <charconv>
#include <ctime>
#include <optional>

namespace ns::web {
namespace io = boost::asio;
using Json = nlohmann::json;
using namespace std::chrono;
using namespace std::chrono_literals;
namespace {
std::optional<unsigned> number(std::string_view text) {
    unsigned n{};
    if (text.empty() || (text.size()>1 && text.front()=='0')) return {};
    auto [end,ec] = std::from_chars(text.data(),text.data()+text.size(),n);
    if (ec!=std::errc{} || end!=text.data()+text.size()) return {};
    return n;
}

using Version = std::array<unsigned,3>;
std::optional<Version> version(std::string_view s) {
    Version parts{};
    for (auto& item : parts) {
        auto pos = s.find('.');
        if ((pos==s.npos)!=(&item==&parts.back())) return {};
        auto n = number(s.substr(0,pos));
        if (!n) return {};
        item = *n;
        if (pos!=s.npos) s.remove_prefix(pos+1);
    }
    return parts;
}

std::string timestamp() {
    auto t = std::time(nullptr);
    std::tm tm{};
    char buf[32]{};
    gmtime_r(&t,&tm);
    std::strftime(buf,sizeof(buf),"%FT%TZ",&tm);
    return buf;
}

Json status(std::string_view code) {
    return {{"status",code},{"currentVersion",NS_VERSION},{"latestVersion",nullptr},
            {"updateAvailable",code=="available"},{"release",nullptr}};
}

std::string bounded(const Json& field, std::size_t limit, const std::string& fallback) {
    if (field.is_null()) return fallback;
    auto text = field.get<std::string>();
    if (text.find_first_not_of(" \r\n\t")==text.npos) return fallback;
    if (text.size()>limit) {
        while (limit && (static_cast<unsigned char>(text[limit])&0xc0)==0x80) --limit;
        text.resize(limit);
        text += "…";
    }
    return text;
}

Json parse_release(const Json& data) {
    if (data.at("draft")!=false || data.at("prerelease")!=false) throw std::invalid_argument("release");
    const auto tag = data.at("tag_name").get<std::string>();
    if (!tag.starts_with("v")) throw std::invalid_argument("tag");
    const auto latest = tag.substr(1);
    const auto remote = version(latest).value(), local = version(NS_VERSION).value();
    auto out = status(remote>local ? "available" : remote<local ? "ahead" : "current");
    auto url = "https://github.com/ATMLuck/NapSakuraneko/releases/tag/"+tag;
    const auto published = data.at("published_at").get<std::string>();
    std::tm tm{};
    if (data.at("html_url")!=url || published.size()!=20 ||
        strptime(published.c_str(),"%FT%TZ",&tm)!=published.c_str()+published.size())
        throw std::invalid_argument("metadata");
    char canonical[32]{};
    timegm(&tm);
    std::strftime(canonical,sizeof(canonical),"%FT%TZ",&tm);
    if (published!=canonical) throw std::invalid_argument("date");
    out["latestVersion"] = latest;
    out["release"] = {{"tag",tag},{"url",url},{"publishedAt",published},
                      {"name",bounded(data.at("name"),256,"NapSakuraneko "+tag)},
                      {"notes",bounded(data.at("body"),16384,"此版本未提供更新说明。")}};
    return out;
}

seconds clamp_backoff(seconds delay) { return std::clamp(delay,1s,seconds(1h)); }

seconds backoff(const ReleaseResponse& response) {
    if (auto n = number(response.retry_after)) return clamp_backoff(seconds(*n));
    std::tm tm{};
    if (strptime(response.retry_after.c_str(),"%a, %d %b %Y %T GMT",&tm))
        return clamp_backoff(seconds(timegm(&tm)-std::time(nullptr)));
    if (auto reset = number(response.reset))
        return clamp_backoff(seconds(static_cast<std::time_t>(*reset)-std::time(nullptr)));
    return 5min;
}
} // namespace

Updates::Updates(io::any_io_executor executor, Fetch fetch, Now now, milliseconds timeout)
    : deadline_(executor), waiters_(executor,steady_clock::time_point::max()),
      fetch_(std::move(fetch)), now_(std::move(now)), timeout_(timeout) {}

void Updates::finish(Json out, seconds ttl) {
    active_->done = true;
    active_.reset();
    deadline_.cancel();
    expires_ = now_()+ttl;
    out["checkedAt"] = timestamp();
    out["cached"] = false;
    result_ = std::move(out);
    waiters_.cancel();
}
void Updates::abort() {
    if (!active_) return;
    if (active_->cancel) active_->cancel();
    finish(status("unavailable"),5min);
}
void Updates::stop() {
    stopped_ = true;
    abort();
}

io::awaitable<void> Updates::request(std::shared_ptr<Attempt> attempt) {
    if (attempt->done) co_return;
    if (!fetch_) {
        finish(status("unavailable"),5min);
        co_return;
    }
    auto r = co_await fetch_(false,etag_,attempt->cancel);
    if (attempt->done) co_return;
    const bool missing = r.code==404;
    if (missing) {
        // A private, renamed or inaccessible repository may also return 404.
        r = co_await fetch_(true,"",attempt->cancel);
        if (attempt->done) co_return;
    }
    if (r.code==429 || (r.code==403 && (r.remaining=="0" || !r.retry_after.empty() ||
        r.body.find("rate limit")!=std::string::npos))) {
        finish(status("rate_limited"),backoff(r));
        co_return;
    }
    auto ttl = r.remaining=="0" ? std::max(60s,backoff(r)) : 60s;
    if (!missing && r.code==304 && !etag_.empty() && (r.etag.empty() || r.etag==etag_) && !previous_.is_null()) {
        finish(previous_,ttl);
        co_return;
    }
    if (r.code!=200) throw std::invalid_argument("upstream");
    auto data = ob::parse(r.body);
    if (missing && (data.at("full_name")!="ATMLuck/NapSakuraneko" || data.at("private")!=false))
        throw std::invalid_argument("repository");
    auto out = missing ? status("no_release") : parse_release(data);
    etag_ = !missing && r.etag.size()<=256 && r.etag.find_first_of("\r\n")==r.etag.npos ? r.etag : "";
    previous_ = out;
    finish(std::move(out),ttl);
}

io::awaitable<Json> Updates::check() {
    if (stopped_ || (!result_.is_null() && now_()<expires_)) {
        if (result_.is_null()) {
            auto out = status("unavailable");
            out["checkedAt"] = timestamp();
            out["cached"] = true;
            co_return out;
        }
        auto out = result_;
        out["cached"] = true;
        co_return out;
    }
    if (!active_) {
        active_ = std::make_shared<Attempt>();
        deadline_.expires_after(timeout_);
        deadline_.async_wait([this,a=active_](auto ec){ if (!ec && !a->done) abort(); });
        io::co_spawn(deadline_.get_executor(),request(active_),[this,a=active_](std::exception_ptr e) {
            if (e && !a->done) finish(status("unavailable"),5min);
        });
    }
    // co_spawn may complete inline with an injected response.
    if (active_) {
        boost::system::error_code ec;
        co_await waiters_.async_wait(io::redirect_error(io::use_awaitable,ec));
    }
    co_return result_;
}
} // namespace ns::web
