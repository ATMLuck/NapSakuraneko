#include "qq/probe.hpp"
#include <gtest/gtest.h>
#include <ctime>

namespace {
using ns::Json;
class ProbeTest : public testing::Test {
protected:
    ns::Probe p;
    unsigned seq = 0;
    Json hello = {{"v",1},{"kind","hello"},{"clientBuild","1.0-1"},
                  {"capabilities",{"session.status","session.qr","message.receive","message.send"}}};
    Json cfg = {{"expectedUin","10001"},{"privateUin","10002"},{"groupUin","10003"}};
    Json send = {{"cmd","send"},{"channel","private"}};
    Json marker = {{"peer",{{"kind","private"},{"targetUin","10002"},{"nativePeerId","uid"}}},
                   {"senderUin","10002"},{"nativeId","9007199254740993"},{"time",std::time(nullptr)},
                   {"segments",Json::array({{{"kind","text"},{"text","NS-A"}}})}};
    void SetUp() override { p.welcome(hello); }
    void event(std::string name, Json data) {
        p.event({{"v",1},{"kind","event"},{"session",p.session()},{"name",name},{"seq",++seq},{"data",data}});
    }
    void online(std::string uin = "10001") {
        event("session.status",{{"state","online"},{"uin",uin},{"send",true},{"receive",true}});
    }
    Json result(Json req, Json data = Json::object()) {
        return {{"v",1},{"kind","result"},{"session",p.session()},{"id",req["id"]},
                {"outcome","confirmed"},{"data",data}};
    }
    void subscribe() {
        auto sub = p.request({{"cmd","subscribe"}});
        p.result(result(sub));
    }
    void ready() { online(); p.bind(cfg); subscribe(); }
};

TEST(Frame, NetworkOrderAndBounds) {
    EXPECT_EQ(ns::length({0,0,1,2}),258u);
    EXPECT_EQ(ns::length({0,16,0,0}),ns::max_frame);
    EXPECT_THROW(ns::length({0,0,0,0}),std::invalid_argument);
    EXPECT_THROW(ns::length({0,16,0,1}),std::invalid_argument);
    EXPECT_THROW(ns::frame(Json::array()),std::invalid_argument);
    auto s = ns::frame({{"x","猫"}});
    EXPECT_EQ(s.size(), 15u);
    EXPECT_EQ(s[3], 11);
}

TEST_F(ProbeTest, LoginAndRedaction) {
    EXPECT_THROW(p.bind(cfg),std::invalid_argument);
    event("session.status",{{"state","login"},{"detail","qr_ready"}});
    auto qr = p.request({{"cmd","login"}});
    event("session.status",{{"state","login"},{"detail","qr_ready"}});
    EXPECT_EQ(p.result(result(qr,{{"png","placeholder"}}))["png"],"placeholder");
    online();
    EXPECT_THROW(p.request({{"cmd","login"}}),std::invalid_argument);
    auto bad = cfg;
    bad["expectedUin"] = "10002";
    EXPECT_THROW(p.bind(bad),std::invalid_argument);
    bad = cfg;
    bad["groupUin"] = "9223372036854775808";
    EXPECT_THROW(p.bind(bad),std::invalid_argument);
    p.bind(cfg);
    EXPECT_EQ(p.status().dump().find("10001"),std::string::npos);
}

TEST_F(ProbeTest, ContinueOnlyWhenSingleAccountLoginIsOffered) {
    const Json cmd = {{"cmd","continue-login"}};
    event("session.status",{{"state","login"},{"detail","quick_login"}});
    EXPECT_THROW(p.request(cmd),std::invalid_argument);
    p.disconnected();
    seq = 0;
    hello["capabilities"].push_back("session.continue");
    p.welcome(hello);
    event("session.status",{{"state","login"},{"detail","quick_login"}});
    EXPECT_THROW(p.request({{"cmd","login"}}),std::invalid_argument);
    auto action = p.request(cmd);
    EXPECT_EQ(action["name"],"session.continue");
    EXPECT_EQ(p.result(result(action))["outcome"],"confirmed");
    EXPECT_FALSE(p.active());
    online();
    EXPECT_THROW(p.request(cmd),std::invalid_argument);
}

TEST_F(ProbeTest, OnlyExplicitSubscriptionAndMatchingSender) {
    online();
    p.bind(cfg);
    event("message.receive",marker);
    subscribe();
    auto other = marker;
    other["senderUin"] = "10004";
    event("message.receive",other);
    other = marker;
    other["segments"][0]["text"] = "ignored";
    event("message.receive",other);
    EXPECT_THROW(p.request(send),std::invalid_argument);
    event("message.receive",marker);
    event("message.receive",marker);
    EXPECT_EQ(p.status()["private"]["received"],1);
    auto r = p.request(send);
    EXPECT_EQ(r["data"]["sourceId"],"9007199254740993");
    EXPECT_EQ(r["data"]["segments"][0]["text"],"NapSakuraneko 私聊测试");
    auto stale = result(r);
    stale["id"] = "other";
    EXPECT_TRUE(p.result(stale).is_null());
    EXPECT_TRUE(p.busy());
    p.result(result(r,{{"nativeId","9007199254740994"},{"selfEcho",true}}));
    EXPECT_TRUE(p.status()["private"]["nativeReceipt"]);
    EXPECT_THROW(p.request(send),std::invalid_argument);
}

TEST_F(ProbeTest, GroupAndUncertainDelivery) {
    ready();
    marker["peer"] = {{"kind","group"},{"nativePeerId","10003"},{"targetUin","10003"}};
    event("message.receive",marker);
    send["channel"] = "group";
    auto r = p.request(send);
    EXPECT_EQ(r["data"]["segments"][0]["text"],"NapSakuraneko 群聊测试");
    auto ack = result(r,{{"nativeId","65"},{"selfEcho",false}});
    EXPECT_THROW(p.result(ack),std::invalid_argument);
    p.timeout();
    EXPECT_EQ(p.status()["group"]["send"],"unknown");
    EXPECT_TRUE(p.result(ack).is_null());
    EXPECT_THROW(p.request(send),std::invalid_argument);
}

TEST_F(ProbeTest, MismatchAndSessionLoss) {
    ready();
    event("message.receive",marker);
    online("10009");
    EXPECT_EQ(p.status()["identity"],"mismatch");
    EXPECT_THROW(p.request(send),std::invalid_argument);
    online();
    subscribe();
    EXPECT_THROW(p.request(send),std::invalid_argument);
    event("message.receive",marker);
    auto ack = result(p.request(send));
    p.disconnected();
    p.welcome(hello);
    EXPECT_THROW(p.result(ack),std::invalid_argument);
    EXPECT_EQ(p.status()["private"]["send"],"unknown");
}

TEST_F(ProbeTest, RejectUnsupportedAndOutOfOrder) {
    ++seq;
    EXPECT_THROW(online(),std::invalid_argument);
    p.disconnected();
    hello["v"] = 2;
    EXPECT_THROW(p.welcome(hello),std::invalid_argument);
    hello["v"] = 1;
    hello["capabilities"] = Json::array({"session.status"});
    p.welcome(hello);
    seq = 0;
    online();
    EXPECT_THROW(p.bind(cfg),std::invalid_argument);
}
}
