#include "onebot11/codec.hpp"
#include "runtime/config.hpp"
#include "runtime/trial.hpp"
#include "storage/store.hpp"
#include <gtest/gtest.h>
#include <sqlite3.h>
#include <filesystem>
#include <fstream>
#include <sys/wait.h>
#include <unistd.h>

namespace ns {
namespace {
using ob::Json;
constexpr auto self = "10001";
constexpr Seconds start = 1800000000, day = 86400;
const Peer group{Channel::Group, "30001", "native-peer"};
Message sample(std::string native = "9007199254740993") {
    return {group, std::move(native), start, {"20001","林","小林","member"},
            {{Segment::Mention,self},{Segment::Text," /ping"}}};
}

TEST(Codec, PreciseEchoAndIntegerBoundaries) {
    const std::string echo = R"({"seq":12345678901234567890123456789,"x":[false,"\"}"],"e":1.20e-30})";
    auto req = ob::decode(R"({"action":"get_status","params":{"echo":0},"e\u0063ho": )" + echo + " }", self);
    EXPECT_EQ(req.error, Error::Ok);
    EXPECT_EQ(req.echo, echo);
    auto out = ob::response(req, Error::Ok, ob::status({true,true}));
    EXPECT_NE(out.find(echo), out.npos);
    EXPECT_FALSE(Json::parse(out).contains("post_type"));
    for (auto value : {"0","null","false","[]","\"\"","{}"}) {
        auto packet = ob::decode(std::string(R"({"echo":)") + value + R"(,"action":"bogus"})", self);
        EXPECT_EQ(packet.error, Error::UnknownAction);
        EXPECT_EQ(packet.echo, value);
        EXPECT_EQ(Json::parse(ob::response(packet, packet.error))["echo"], Json::parse(value));
    }
    auto max = ob::decode(R"({"action":"send_msg","params":{"message":"x","user_id":9223372036854775807}})",self);
    EXPECT_EQ(max.command.peer.uin, "9223372036854775807");
    auto event = ob::message(max.command.peer.uin, 42, sample());
    EXPECT_EQ(event["self_id"].get<std::int64_t>(), INT64_MAX);
    for (auto bad : {R"("01")","-1","0","1.0","1e2","9223372036854775808","true","null"}) {
        auto packet = std::string(R"({"action":"send_msg","params":{"message":"x","user_id":)") + bad + "}}";
        EXPECT_EQ(ob::decode(packet,self).error, Error::Invalid);
    }
}

TEST(Codec, RejectInvalidAndAmbiguousActions) {
    for (auto s : {"{", "[]", R"({"action":"get_status","action":"get_status"})",
                   R"({"action":"send_private_msg","params":{"group_id":4,"message":"x"}})",
                   R"({"action":"send_msg","params":{"user_id":3,"group_id":4,"message":"x"}})",
                   R"({"action":"send_msg","params":{"user_id":3,"message_type":"group","message":"x"}})",
                   R"({"action":"send_msg","params":{"user_id":3,"message":"x","auto_escape":1}})",
                   R"({"action":"send_msg","params":{"user_id":3,"message":"[CQ:at,qq=10001]"}})",
                   R"({"action":"send_msg","params":{"group_id":3,"message":"[CQ:at,qq=2,qq=3]"}})",
                   R"({"action":"get_status","params":{"self_id":"10002"}})",
                   R"({"action":"get_msg","params":{"message_id":2147483648}})"})
        EXPECT_EQ(ob::decode(s,self).error, Error::Invalid) << s;
    EXPECT_EQ(ob::decode(R"({"action":"send_msg","params":{"group_id":3,"message":"[CQ:at,qq=all]"}})",self).error,
              Error::Unsupported);
    EXPECT_EQ(ob::decode(R"({"action":"send_msg","params":{"group_id":3,"message":{"type":"image","data":{}}}})",self).error,
              Error::Unsupported);
    EXPECT_EQ(ob::decode(R"({"action":"get_status_async"})", self).error, Error::UnknownAction);
    EXPECT_EQ(ob::decode(std::string(50,'[') + std::string(50,']'),self).error, Error::Invalid);
}

TEST(Codec, RecallAndNotice) {
    auto req = ob::decode(R"({"action":"delete_msg","params":{"message_id":"43"},"echo":false})",self);
    EXPECT_EQ(req.error,Error::Ok);
    EXPECT_EQ(req.command.action,Action::Recall);
    EXPECT_EQ(req.command.id,43);
    EXPECT_EQ(req.echo,"false");
    for (auto bad : {"0","null","-1","2147483648","true","3.5"}) {
        auto s = std::string(R"({"action":"delete_msg","params":{"message_id":)") + bad + "}}";
        EXPECT_EQ(ob::decode(s,self).error,Error::Invalid);
    }
    auto notice = ob::recalled(self,start,group,43,"20001",self);
    EXPECT_EQ(notice["notice_type"],"group_recall");
    EXPECT_EQ(notice["user_id"],20001);
    EXPECT_EQ(notice["operator_id"],10001);
    EXPECT_EQ(notice["message_id"],43);
    auto direct = ob::recalled(self,start,{Channel::Private,"20001","uid"},43,"20001","20001");
    EXPECT_EQ(direct["notice_type"],"friend_recall");
    EXPECT_FALSE(direct.contains("group_id"));
}

TEST(Codec, TextCqAndObjectRoundTrip) {
    std::vector<Segment> parts{{Segment::Reply,"2147483647"},{Segment::Mention,"123"},
                               {Segment::Text," \n& [CQ:at,qq=all] &amp; 樱🌸"}};
    EXPECT_EQ(ob::segments(ob::raw(parts)), parts);
    EXPECT_EQ(ob::segments("&amp;#91;&#91;&#93;&#44;").front().value,"&#91;[]&#44;");
    EXPECT_EQ(ob::segments("[CQ:at,qq=1]",true).front().kind,Segment::Text);
    auto one = ob::segments(Json{{"type","text"},{"data",{{"text"," a "}}}});
    ASSERT_EQ(one.size(),1u);
    EXPECT_EQ(one.front().value," a ");
    EXPECT_EQ(ob::segments(ob::message(self,7,sample()).at("message")),sample().segments);
}

class State : public testing::Test {
protected:
    std::string root, path;
    void SetUp() override {
        char dir[] = "/tmp/ns-core-XXXXXX";
        ASSERT_NE(mkdtemp(dir),nullptr);
        root = dir;
        path = root + "/state.db";
    }
    void TearDown() override { if (!root.empty()) std::filesystem::remove_all(root); }
    std::string sql(const char* query) {
        sqlite3* db{};
        if (sqlite3_open(path.c_str(),&db)) throw std::runtime_error("test database");
        std::string result;
        auto rc = sqlite3_exec(db,query,[](void* out,int,char** v,char**) {
            *static_cast<std::string*>(out) = v[0];
            return 0;
        }, &result,nullptr);
        sqlite3_close(db);
        EXPECT_EQ(rc,SQLITE_OK);
        return result;
    }
};

TEST_F(State, Over5000MappingsAndAccountBoundRestart) {
    {
        Store db(path,self,start);
        for (int i=1; i<=5001; ++i) {
            auto result = db.receive(sample(std::to_string(i)),start);
            ASSERT_TRUE(result.inserted);
            ASSERT_EQ(result.id,i);
        }
    }
    EXPECT_THROW(Store(path,"10002",start),std::runtime_error);
    Store db(path,self,start);
    EXPECT_FALSE(db.receive(sample("1"),start).inserted);
    auto first = db.get(1,start);
    ASSERT_TRUE(first);
    EXPECT_EQ(first->segments,sample().segments);
    EXPECT_EQ(first->peer.native,"native-peer");
    EXPECT_EQ(db.locate(group,"5001",start)->id,5001);
    auto msg = sample("1");
    msg.peer.channel = Channel::Private;
    EXPECT_EQ(db.receive(msg,start).id,5002);
}

TEST_F(State, ExpirationAndNoReuse) {
    {
        Store db(path,self,start);
        db.receive(sample(),start);
        EXPECT_TRUE(db.get(1,start+7*day-1));
        EXPECT_FALSE(db.get(1,start+7*day));
        EXPECT_TRUE(db.locate(1,start+7*day));
        EXPECT_FALSE(db.locate(1,start+30*day));
    }
    {
        Store db(path,self,start+7*day,14,60);
        EXPECT_FALSE(db.get(1,start+7*day));
        EXPECT_EQ(db.receive(sample("2"),start+7*day).id,2);
    }
    Store db(path,self,start+8*day,1,10);
    EXPECT_FALSE(db.get(2,start+8*day));
    EXPECT_TRUE(db.locate(2,start+8*day));
    EXPECT_EQ(db.receive(sample(),start+10*day).id,3);
}

TEST_F(State, OnlyIncomingDirectRoutesSurviveRestartWithinRetention) {
    auto direct = sample("1");
    direct.peer = {Channel::Private,"20001","u_first"};
    direct.segments = {{Segment::Text,"first"}};
    {
        Store db(path,self,start);
        db.receive(direct,start);
        auto next = direct;
        next.native_id = "2";
        next.peer.native = "u_next";
        db.receive(next,start+1);
        auto outgoing = next;
        outgoing.native_id = "3";
        outgoing.peer.native = "u_out";
        outgoing.sender.uin = self;
        db.receive(outgoing,start+2);
        EXPECT_FALSE(db.private_route(group.uin,start+3));
        db.receive(sample(),start+3);
    }
    Store db(path,self,start+8*day);
    EXPECT_FALSE(db.get(1,start+8*day));
    EXPECT_EQ(db.private_route("20001",start+8*day),"u_next");
    EXPECT_FALSE(db.private_route(group.uin,start+8*day));
    db.recall(direct.peer,"2",start+8*day);
    EXPECT_EQ(db.private_route("20001",start+8*day),"u_first");
    EXPECT_FALSE(db.private_route("20001",start+30*day));
}

TEST_F(State, RecallBeforeOrAfterMessage) {
    Store db(path,self,start);
    db.receive(sample(),start);
    ASSERT_TRUE(db.recall(group,sample().native_id,start));
    ASSERT_FALSE(db.recall(group,sample().native_id,start));
    EXPECT_FALSE(db.get(1,start));
    EXPECT_TRUE(db.locate(1,start)->recalled);
    EXPECT_TRUE(db.recall(group,"early",start));
    EXPECT_FALSE(db.receive(sample("early"),start).inserted);
    EXPECT_FALSE(db.get(2,start));
    EXPECT_EQ(sql("SELECT count(*) FROM snapshot"),"0");
}

TEST_F(State, NativeQuoteSequenceAndTime) {
    auto msg = sample("100");
    msg.sequence = "42";
    auto copy = sample("101");
    copy.segments = {{Segment::Reply,"900"},{Segment::Text,"test"}};
    copy.reply_sequence = msg.sequence;
    copy.reply_time = msg.time;
    {
        Store db(path,self,start);
        db.receive(msg,start);
    }
    Store db(path,self,start);
    ASSERT_EQ(db.quoted(copy,start)->id,1);
    ++copy.reply_time;
    EXPECT_FALSE(db.quoted(copy,start));
    --copy.reply_time;
    copy.peer.uin = "30002";
    EXPECT_FALSE(db.quoted(copy,start));
    copy.peer = group;
    msg.native_id = "102";
    db.receive(msg,start);
    EXPECT_FALSE(db.quoted(copy,start));
    copy.segments.front().value = "100";
    EXPECT_EQ(db.quoted(copy,start)->id,1);
    db.recall(group,"100",start);
    EXPECT_TRUE(db.quoted(copy,start)->recalled);
}

TEST_F(State, RecallUpgradeAndRecovery) {
    auto outgoing = sample("77");
    outgoing.sender.uin = self;
    {
        Store db(path,self,start);
        ASSERT_EQ(db.receive(sample(),start).id,1);
        ASSERT_EQ(db.receive(outgoing,start).id,2);
    }
    sql("DROP INDEX recall_once; ALTER TABLE operation DROP COLUMN is_recall; PRAGMA user_version=1");
    {
        Store db(path,self,start);
        ASSERT_TRUE(db.get(2,start));
        EXPECT_FALSE(db.prepare_recall("other",1,start));
        ASSERT_TRUE(db.prepare_recall("a",2,start));
        EXPECT_FALSE(db.prepare_recall("duplicate",2,start));
        db.finish("a",false,start);
        ASSERT_TRUE(db.prepare_recall("b",2,start));
        db.dispatch("b",start);
    }
    {
        Store db(path,self,start);
        EXPECT_FALSE(db.prepare_recall("retry",2,start));
        EXPECT_TRUE(db.recall(group,"77",start));
        EXPECT_FALSE(db.recall(group,"77",start,"b"));
        EXPECT_FALSE(db.get(2,start));
        EXPECT_TRUE(db.get(1,start));
    }
    EXPECT_EQ(sql("SELECT state FROM operation WHERE id='b'"),"confirmed");
    EXPECT_EQ(sql("PRAGMA user_version"),"2");
}

TEST_F(State, RollbackAndSelfEchoMerge) {
    Store db(path,self,start);
    auto m = sample();
    m.sender.uin = self;
    db.prepare("op",group,start);
    EXPECT_THROW(db.confirm("op",m,start),std::runtime_error);
    EXPECT_FALSE(db.locate(1,start));
    db.dispatch("op",start);
    EXPECT_THROW(db.dispatch("op",start),std::runtime_error);
    EXPECT_EQ(db.receive(m,start).id,1);
    db.finish("op",true,start);
    EXPECT_EQ(db.confirm("op",m,start),1);
    EXPECT_EQ(sql("SELECT state FROM operation"),"confirmed");
    EXPECT_EQ(sql("SELECT count(*) FROM message_map"),"1");
}

TEST_F(State, ProcessCrashBeforeAndAfterDispatch) {
    const auto pid = fork();
    ASSERT_GE(pid,0);
    if (!pid) {
        Store db(path,self,start);
        db.prepare("a",group,start);
        db.prepare("b",group,start);
        db.dispatch("b",start);
        _exit(0);
    }
    int status{};
    ASSERT_EQ(waitpid(pid,&status,0),pid);
    ASSERT_EQ(status,0);
    Store db(path,self,start);
    EXPECT_EQ(sql("SELECT state FROM operation WHERE id='a'"),"rejected");
    EXPECT_EQ(sql("SELECT state FROM operation WHERE id='b'"),"unknown");
    EXPECT_THROW(db.dispatch("b",start),std::runtime_error);
}

TEST_F(State, ExhaustionAndFutureSchemaFailClosed) {
    {
        Store db(path,self,start);
        sql("UPDATE account_state SET next_id=2147483647");
        EXPECT_EQ(db.receive(sample(),start).id, INT32_MAX);
        EXPECT_THROW(db.receive(sample("overflow"),start),std::runtime_error);
        EXPECT_EQ(sql("SELECT count(*) FROM message_map"),"1");
    }
    sql("PRAGMA user_version=3");
    EXPECT_THROW(Store(path,self,start),std::runtime_error);
}

TEST(Trial, ScopeExpiryAndSingleUse) {
    Config cfg{self, "", "", Endpoint("ws://localhost/ws"), {}};
    cfg.trial = Trial{"20001",group.uin};
    auto msg = sample();
    TrialRoute route;
    EXPECT_FALSE(route.accepts(cfg,msg,start));
    msg.segments.back().value = " /nsc";
    EXPECT_TRUE(route.accepts(cfg,msg,start));
    EXPECT_FALSE(route.accepts(cfg,msg,start+61));
    msg.segments.front().value = "20001";
    EXPECT_FALSE(route.accepts(cfg,msg,start));
    msg.segments.front().value = self;
    route.grant(msg,1,1);
    Command send;
    send.action = Action::Send;
    send.peer = group;
    send.segments = {{Segment::Text,"NS-C OK"}};
    EXPECT_FALSE(route.consume(cfg,send,2,1));
    EXPECT_FALSE(route.consume(cfg,send,1,2));
    send.peer.uin = "90001";
    EXPECT_FALSE(route.consume(cfg,send,1,1));
    send.peer = group;
    route.until = TrialRoute::Clock::now();
    EXPECT_FALSE(route.consume(cfg,send,1,1));
    route.grant(msg,2,3);
    EXPECT_TRUE(route.consume(cfg,send,2,3));
    EXPECT_FALSE(route.consume(cfg,send,2,3));
    EXPECT_FALSE(route.accepts(cfg,msg,start));
}

TEST_F(State, ConfigLimitsSecretsAndEndpoint) {
    const auto token = root + "/token", config = root + "/config";
    std::ofstream(token) << "placeholder\r\n";
    Json j = Json::parse(R"({"configVersion":1,"account":{"expectedUin":"10001"},"storage":{},
         "network":{"websocketClients":[{"enable":true,"name":"test","url":"wss://[::1]:6443/ws"}]}})");
    j["storage"]["database"] = path;
    auto& w = j["network"]["websocketClients"][0];
    w["tokenFile"] = token;
    auto load = [&] { std::ofstream(config) << j; return load_config(config); };
    auto cfg = load();
    EXPECT_EQ(cfg.endpoint.host,"::1");
    EXPECT_EQ(cfg.token,"placeholder");
    EXPECT_EQ(cfg.heartbeat,30000);
    EXPECT_EQ(cfg.snapshots,7);
    EXPECT_FALSE(cfg.trial);
    EXPECT_FALSE(cfg.access);
    j["access"] = Json::object();
    auto locked = load();
    ASSERT_TRUE(locked.access);
    EXPECT_TRUE(locked.access->empty());
    EXPECT_FALSE(locked.access->allows(false,"20001"));
    j["access"] = {{"allowAllPrivate",true},{"groupUins",{"30001","30002"}}};
    auto mixed = load();
    EXPECT_TRUE(mixed.access->allows(false,"20001"));
    EXPECT_TRUE(mixed.access->allows(true,"30002"));
    EXPECT_FALSE(mixed.access->allows(true,"30003"));
    j["access"]["allowAllGroups"] = true;
    EXPECT_THROW(load(),std::exception);
    j["access"].erase("groupUins");
    EXPECT_TRUE(load().access->allows(true,"30003"));
    for (auto bad : {R"({"allowAllPrivate":1})",R"({"allowAllGroups":"true"})",
                     R"({"privateUins":["01"]})",R"({"privateUins":["10001"]})",
                     R"({"groupUins":["3","3"]})",R"({"groupUins":[3]})",R"({"privateUins":"*"})",
                     R"({"allowAll":true})"}) {
        j["access"] = Json::parse(bad);
        EXPECT_THROW(load(),std::exception) << bad;
    }
    j["trial"] = {{"privateUin","20001"},{"groupUin","30001"}};
    j["access"] = Json::object();
    EXPECT_THROW(load(),std::exception);
    j.erase("access");
    EXPECT_EQ(load().trial.value().direct,"20001");
    for (const auto* invalid : {"", "010", "10001", "-1"}) {
        j["trial"]["privateUin"] = invalid;
        EXPECT_THROW(load(),std::exception);
    }
    j["trial"] = {{"privateUin","20001"}};
    EXPECT_THROW(load(),std::exception);
    j["trial"]["groupUin"] = 30001;
    EXPECT_THROW(load(),std::exception);
    j.erase("trial");
    for (const auto* u : {"http://host/ws","ws://host","ws://x@y/ws","ws://host/ws?token=foo",
                          "wss://host:99999/ws","ws://host/ws#fragment"})
        EXPECT_THROW((void)Endpoint(u),std::exception);
    for (auto key : {"token","reportSelfMessage","debug","unexpected"}) {
        w[key] = true;
        EXPECT_THROW(load(),std::exception);
        w.erase(key);
    }
    w["verifyCertificate"] = false;
    EXPECT_THROW(load(),std::exception);
    w.erase("verifyCertificate");
    j["limits"]["queueBytes"] = 2048;
    EXPECT_THROW(load(),std::exception);
    j.erase("limits");
    j["storage"]["mappingRetentionDays"] = 6;
    EXPECT_THROW(load(),std::exception);
    j["storage"].erase("mappingRetentionDays");
    std::ofstream(token) << "bad token";
    EXPECT_THROW(load(),std::exception);
}
} // namespace
} // namespace ns
