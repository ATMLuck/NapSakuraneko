#include "webui/updates.hpp"
#include <boost/asio/co_spawn.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/use_future.hpp>
#include <boost/asio/use_awaitable.hpp>
#include <gtest/gtest.h>
#include <deque>

namespace {
using namespace std::chrono_literals;
using namespace ns::web;
using Json = nlohmann::json;
namespace io = boost::asio;
Json release(std::string tag = "v1.10.0") {
    return {{"tag_name",tag},{"draft",false},{"prerelease",false},{"name",nullptr},{"body",""},
            {"html_url","https://github.com/ATMLuck/NapSakuraneko/releases/tag/"+tag},
            {"published_at","2027-01-10T12:00:00Z"}};
}
struct Checker : testing::Test {
    io::io_context ctx;
    std::chrono::steady_clock::time_point now{};
    std::deque<ReleaseResponse> responses;
    std::vector<std::string> calls;
    Updates updates{ctx.get_executor(),[this](bool repo, std::string etag, Updates::Cancel&) -> io::awaitable<ReleaseResponse>{
        calls.push_back(repo ? "repo" : etag);
        co_await io::post(io::use_awaitable);
        if (responses.empty()) throw std::runtime_error("offline");
        auto r = responses.front();
        responses.pop_front();
        co_return r;
    },[this]{return now;}};
    Json check() {
        ctx.restart();
        auto result = io::co_spawn(ctx,updates.check(),io::use_future);
        ctx.run();
        return result.get();
    }
};
TEST_F(Checker, NumericComparisonAndBoundedNotes) {
    auto data = release("v1.10.0");
    data["body"] = std::string(16383,'a')+"中文";
    responses = {{200,data.dump()},{200,release("v" NS_VERSION).dump()},{200,release("v0.99.0").dump()}};
    auto result = check();
    EXPECT_EQ(result["status"],"available");
    EXPECT_EQ(result["updateAvailable"],true);
    EXPECT_FALSE(result["release"]["name"].get<std::string>().empty());
    EXPECT_LT(result["release"]["notes"].get<std::string>().size(),16388u);
    EXPECT_NO_THROW((void)result.dump());
    now += 61s;
    EXPECT_EQ(check()["status"],"current");
    now += 61s;
    EXPECT_EQ(check()["status"],"ahead");
}
TEST_F(Checker, InvalidReleasesNeverSuggestUpdates) {
    for (auto tag : {"1.0.1","v01.2.3","v1.0.1-rc","v2.0.1;touch","v2.3","v1.0.4294967296","v1.0.+1","v1.0.1.1"})
        responses.push_back({200,release(tag).dump()});
    for (auto key : {"draft","prerelease","html_url","published_at"}) {
        auto d=release();
        d[key]=true;
        responses.push_back({200,d.dump()});
    }
    responses.push_back({200,"{bad"});
    auto invalid = release();
    invalid["published_at"] = "2027-02-31T12:00:00Z";
    responses.push_back({200,invalid.dump()});
    while (!responses.empty()) {
        auto result=check();
        EXPECT_EQ(result["status"],"unavailable");
        EXPECT_TRUE(result["release"].is_null());
        EXPECT_EQ(result["updateAvailable"],false);
        now += 301s;
    }
}
TEST_F(Checker, ConcurrentConditionalAndBackoff) {
    responses={{200,release().dump(),"tag"},{304},{429,"","","120"},{403,"","","","","0"}};
    auto first=io::co_spawn(ctx,updates.check(),io::use_future);
    auto second=check();
    EXPECT_EQ(first.get(),second);
    EXPECT_EQ(calls.size(),1u);
    now += 59s;
    second["cached"]=true;
    EXPECT_EQ(check(),second);
    now += 1s;
    EXPECT_EQ(check()["status"],"available");
    EXPECT_EQ(calls.back(),"tag");
    now += 60s;
    EXPECT_EQ(check()["status"],"rate_limited");
    now += 119s;
    EXPECT_EQ(check()["cached"],true);
    now += 1s;
    EXPECT_EQ(check()["status"],"rate_limited");
    EXPECT_EQ(calls.size(),4u);
}
TEST_F(Checker, OnlyConfirmedRepositoryCanHaveNoRelease) {
    responses={{304},{404},{404},{404},{200,R"({"full_name":"ATMLuck/NapSakuraneko","private":false})"}};
    EXPECT_EQ(check()["status"],"unavailable");
    now += 299s;
    EXPECT_EQ(check()["cached"],true);
    now += 1s;
    EXPECT_EQ(check()["status"],"unavailable");
    now += 300s;
    EXPECT_EQ(check()["status"],"no_release");
    EXPECT_EQ(calls.back(),"repo");
}
TEST_F(Checker, ConditionalCacheMustMatchAndRespectQuota) {
    responses={{200,release().dump(),"a"},{304,"","other"},{304,"","a","125","","0"}};
    EXPECT_TRUE(check()["updateAvailable"]);
    now += 60s;
    EXPECT_EQ(check()["status"],"unavailable");
    now += 300s;
    EXPECT_EQ(check()["status"],"available");
    now += 124s;
    EXPECT_TRUE(check()["cached"]);
    now += 1s;
    EXPECT_EQ(check()["status"],"unavailable");
}
TEST_F(Checker, DeadlineAndShutdownCancelFlight) {
    for (bool stop : {false,true}) {
        ctx.restart();
        bool cancelled=false;
        io::steady_timer pending(ctx,10s);
        Updates slow(ctx.get_executor(),[&](bool,std::string,Updates::Cancel& cancel)->io::awaitable<ReleaseResponse>{
            cancel=[&]{ cancelled=true; pending.cancel(); };
            co_await pending.async_wait(io::use_awaitable);
            co_return ReleaseResponse{};
        },std::chrono::steady_clock::now,stop ? 10s : 5ms);
        auto a=io::co_spawn(ctx,slow.check(),io::use_future);
        auto b=io::co_spawn(ctx,slow.check(),io::use_future);
        if (stop) io::post(ctx,[&]{slow.stop();});
        ctx.run();
        EXPECT_TRUE(cancelled);
        EXPECT_EQ(a.get()["status"],"unavailable");
        EXPECT_EQ(b.get()["status"],"unavailable");
    }
}
TEST_F(Checker, BoundedParseClampedBackoffAndPrecheckStop) {
    responses = {{200,std::string(40,'[')+std::string(40,']')},{429,"","","864000"},{200,release().dump()}};
    EXPECT_EQ(check()["status"],"unavailable");
    now += 301s;
    EXPECT_EQ(check()["status"],"rate_limited");
    now += 3599s;
    EXPECT_EQ(check()["cached"],true);
    now += 1s;
    EXPECT_EQ(check()["status"],"available");
    Updates stopped(ctx.get_executor(),{});
    stopped.stop();
    ctx.restart();
    auto future = io::co_spawn(ctx,stopped.check(),io::use_future);
    ctx.run();
    auto result = future.get();
    EXPECT_EQ(result["status"],"unavailable");
    EXPECT_EQ(result["currentVersion"],NS_VERSION);
    EXPECT_TRUE(result["latestVersion"].is_null());
    EXPECT_EQ(result["updateAvailable"],false);
    EXPECT_TRUE(result["release"].is_null());
    EXPECT_TRUE(result["checkedAt"].is_string());
    EXPECT_EQ(result["cached"],true);
}
} // namespace
