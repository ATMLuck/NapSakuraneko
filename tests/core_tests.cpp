#include "onebot11/codec.hpp"
#include "media/images.hpp"
#include <jpeglib.h>
#include "runtime/config.hpp"
#include "runtime/log.hpp"
#include "runtime/trial.hpp"
#include "storage/store.hpp"
#include "webui/server.hpp"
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

TEST(RuntimeLog, PrivatePreviewAndLifecycle) {
    RuntimeLog log;
    auto message = sample();
    message.segments.push_back({Segment::Image,"not-for-display"});
    log.message(1,false,message,true);
    log.message(2,true,message,false);
    auto rows = log.entries();
    ASSERT_EQ(rows.size(),2U);
    EXPECT_EQ(rows[0]["chat"]["text"],"[@] /ping[图片]");
    EXPECT_FALSE(rows[1].contains("chat"));
    EXPECT_EQ(rows.dump().find("not-for-display"),std::string::npos);
    EXPECT_EQ(rows.dump().find("native-peer"),std::string::npos);
    log.forget(1);
    EXPECT_EQ(log.entries().size(),1U);
    message.segments = {{Segment::Text,std::string(1023,'a') + "🌸"}};
    log.message(3,true,message,true);
    rows = log.entries();
    EXPECT_EQ(rows[1]["chat"]["text"],std::string(1023,'a') + "…");
    log.clear_messages();
    EXPECT_EQ(log.entries().size(),1U);
    for (int i=0;i<205;++i) log.info("Core","test");
    rows = log.entries();
    ASSERT_EQ(rows.size(),200U);
    EXPECT_EQ(rows.front()["id"],9);
    EXPECT_EQ(rows.back()["id"],208);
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

TEST(Media, DecodingAndCq) {
    auto img = ob::segments("left[CQ:image,file=base64://YWJj]right");
    ASSERT_EQ(img.size(),3u);
    EXPECT_EQ(img[1].kind,Segment::Image);
    EXPECT_EQ(media::decode(img[1].value,3),"abc");
    EXPECT_EQ(ob::raw(img),"left[CQ:image,file=image]right");
    for (auto s : {"","a","aa","aaa","A=AA","A/B=","QQ+A\n","ab==","=A==","A==="})
        EXPECT_THROW(media::decode(s,10),Error);
    for (auto s : {"YQ==","YWI=","YWJj"}) {
        const auto bytes = media::decode(s,3);
        EXPECT_EQ(media::encode(bytes),s);
        EXPECT_THROW(media::decode(s,bytes.size()-1),Error);
    }
    EXPECT_THROW(media::inspect("not an image"),Error);
    EXPECT_THROW(media::inspect("\xff\xd8\xff\xd9"),Error);
    EXPECT_THROW(media::inspect("\x89PNG\r\n\x1a\n"),Error);
}

TEST(Media, JpegValidation) {
    jpeg_compress_struct encoder{};
    jpeg_error_mgr errors{};
    encoder.err = jpeg_std_error(&errors);
    jpeg_create_compress(&encoder);
    unsigned char* output{};
    unsigned long size{};
    jpeg_mem_dest(&encoder,&output,&size);
    encoder.image_width = 2;
    encoder.image_height = 1;
    encoder.input_components = 3;
    encoder.in_color_space = JCS_RGB;
    jpeg_set_defaults(&encoder);
    jpeg_start_compress(&encoder,TRUE);
    unsigned char pixels[6]{255,0,0,0,255,0};
    JSAMPROW row = pixels;
    jpeg_write_scanlines(&encoder,&row,1);
    jpeg_finish_compress(&encoder);
    jpeg_destroy_compress(&encoder);
    std::string jpeg(reinterpret_cast<char*>(output),size);
    std::free(output);
    auto info = media::inspect(jpeg);
    EXPECT_EQ(info.width,2u);
    EXPECT_EQ(info.height,1u);
    EXPECT_EQ(info.extension,"jpg");
    jpeg.pop_back();
    EXPECT_THROW(media::inspect(jpeg),Error);
}

TEST_F(State, MediaOwnershipAndSnapshot) {
    auto dir = std::filesystem::path(root)/"media";
    media::initialize(dir);
    {
        media::Batch b(dir);
        auto handle = b.write("fake",{"png",1,1});
        EXPECT_EQ(b.read(0,4),"fake");
        EXPECT_THROW(b.read(0,5),Error);
        std::filesystem::create_symlink(dir/handle,dir/b.allocate("bin"));
        EXPECT_THROW(b.read(1,4),Error);
    }
    EXPECT_TRUE(std::filesystem::is_empty(dir));
    std::ofstream(dir/"other") << "keep";
    std::ofstream(dir/(std::string(32,'a')+".bin")) << "stale";
    media::initialize(dir);
    EXPECT_TRUE(std::filesystem::exists(dir/"other"));
    EXPECT_FALSE(std::filesystem::exists(dir/(std::string(32,'a')+".bin")));
    Store db(path,self,start);
    auto msg = sample();
    msg.segments.push_back({Segment::Image,"temporary-handle",4});
    auto saved = db.receive(msg,start);
    EXPECT_EQ(sql("SELECT body FROM snapshot").find("temporary-handle"),std::string::npos);
    auto copy = db.get(saved.id,start);
    ASSERT_TRUE(copy);
    EXPECT_EQ(copy->segments.back(),(Segment{Segment::Image,{}}));
}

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
    sql("DROP TABLE webui_admin; ALTER TABLE account_state DROP COLUMN require_login;"
        "DROP INDEX recall_once; ALTER TABLE operation DROP COLUMN is_recall; PRAGMA user_version=1");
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
    EXPECT_EQ(sql("PRAGMA user_version"),"3");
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
    sql("PRAGMA user_version=4");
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
    j["network"]["websocketClients"][0]["tokenFile"] = token;
    auto load = [&] { std::ofstream(config) << j; return load_config(config); };
    auto cfg = load();
    EXPECT_FALSE(cfg.web.enable);
    EXPECT_EQ(cfg.endpoint.host,"::1");
    EXPECT_EQ(cfg.token,"placeholder");
    EXPECT_EQ(cfg.heartbeat,30000);
    EXPECT_EQ(cfg.snapshots,7);
    EXPECT_EQ(cfg.limits.image_ms,60000);
    EXPECT_EQ(cfg.limits.image_bytes,8388608u);
    j["limits"] = {{"imageTimeoutMs",9000},{"maxImageBytes",2048}};
    EXPECT_EQ(load().limits.image_ms,9000);
    EXPECT_EQ(load().limits.image_bytes,2048u);
    j["limits"]["maxImageBytes"] = 0;
    EXPECT_THROW(load(),std::exception);
    j["limits"] = {{"imageTimeoutMs",300001}};
    EXPECT_THROW(load(),std::exception);
    j.erase("limits");
    EXPECT_FALSE(cfg.trial);
    EXPECT_FALSE(cfg.access);
    j["access"] = Json::object();
    {
        const auto original = j;
        j["account"]["expectedUin"] = "";
        EXPECT_THROW(load(),std::exception);
        j["configVersion"] = 2;
        EXPECT_TRUE(load().web.enable);
        EXPECT_EQ(load().web.port,6960);
        EXPECT_TRUE(load().web.log_qr);
        for (auto invalid : {R"({"enable":false})",R"({"port":0})",R"({"port":65536})",
                R"({"publicUrl":"https://host/?secret"})",R"({"publicUrl":"https://user@host"})",
                R"({"listen":"localhost"})",R"({"staticDir":"../"})",R"({"logQrCode":"true"})",
                R"({"sessionIdleSeconds":60,"sessionMaxSeconds":50})",R"({"user":"admin"})"}) {
            j["webui"] = Json::parse(invalid);
            EXPECT_THROW(load(),std::exception) << invalid;
        }
        j["webui"] = {{"publicUrl","https://example.invalid"},{"logQrCode",false}};
        EXPECT_EQ(load().web.public_url,"https://example.invalid/");
        EXPECT_FALSE(load().web.log_qr);
        j = original;
    }
    auto locked = load();
    ASSERT_TRUE(locked.access);
    EXPECT_TRUE(locked.access->empty());
    EXPECT_FALSE(locked.access->allows(false,"20001"));
    setenv("NS_CLIENT_SETUP","login",1);
    EXPECT_TRUE(load().access->login_only);
    EXPECT_TRUE(load().access->validation);
    for (auto bad : {R"({"allowAllPrivate":true})",R"({"allowAllGroups":true})",
                     R"({"privateUins":["20001"]})",R"({"groupUins":["30001"]})"}) {
        j["access"] = Json::parse(bad);
        EXPECT_THROW(load(),std::exception);
    }
    j.erase("access");
    EXPECT_THROW(load(),std::exception);
    unsetenv("NS_CLIENT_SETUP");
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
    auto& w = j["network"]["websocketClients"][0];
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

TEST_F(State, WebUIUpgradeBindingAndAtomicReset) {
    {
        Store db(path,self,start);
        auto msg = sample();
        msg.sequence="4";
        db.receive(msg,start);
        db.prepare("work",group,start);
        EXPECT_THROW(db.unbind(),std::runtime_error);
    }
    sql("DROP TABLE webui_admin; ALTER TABLE account_state DROP COLUMN require_login; PRAGMA user_version=2");
    const auto admin = web::derive("admin",web::random_hex(16));
    {
        Store db(path,"",start);
        EXPECT_EQ(db.account(),self);
        EXPECT_TRUE(db.get(1,start));
        EXPECT_FALSE(db.administrator());
        db.save_admin(admin,start,true);
        EXPECT_THROW(db.save_admin(admin,start,true),std::runtime_error);
        EXPECT_THROW(db.bind("90001"),std::runtime_error);
        sql("CREATE TRIGGER reject_reset BEFORE UPDATE ON account_state BEGIN SELECT RAISE(ABORT,'rollback'); END");
        EXPECT_THROW(db.unbind(),std::runtime_error);
        EXPECT_TRUE(db.get(1,start));
        sql("DROP TRIGGER reject_reset");
        db.unbind();
        EXPECT_TRUE(db.account().empty());
        EXPECT_FALSE(db.get(1,start));
        EXPECT_THROW(db.receive(sample(),start),std::runtime_error);
    }
    for (auto table : {"operation","native_sequence","snapshot","message_map"})
        EXPECT_EQ(sql((std::string("SELECT COUNT(*) FROM ")+table).c_str()),"0");
    EXPECT_EQ(sql("PRAGMA user_version"),"3");
    EXPECT_EQ(sql("SELECT typeof(salt)||length(password_hash) FROM webui_admin"),"blob32");
    {
        Store db(path,"",start);
        EXPECT_TRUE(db.require_login());
        EXPECT_EQ(db.administrator()->hash,admin.hash);
        db.bind("90001");
        EXPECT_GT(db.receive(sample(),start).id,1);
    }
    Store reopened(path,"",start);
    EXPECT_EQ(reopened.account(),"90001");
    EXPECT_FALSE(reopened.require_login());
    EXPECT_THROW(Store(path,self,start),std::runtime_error);
}

TEST(WebUI, KdfAndErasure) {
    std::string password = web::random_hex(16);
    const auto a = web::derive("a_B-9",password), b = web::derive("a_B-9",password);
    EXPECT_NE(a.salt,b.salt);
    EXPECT_NE(a.hash,b.hash);
    EXPECT_TRUE(web::verify(a,password));
    EXPECT_FALSE(web::verify(a,"wrong"));
    EXPECT_FALSE(web::valid_username("a b"));
    EXPECT_FALSE(web::valid_password("一二三四五六七八九"));
    EXPECT_TRUE(web::valid_password("一二三四五六七八九十"));
    const auto length = password.size();
    web::wipe(password);
    EXPECT_TRUE(password.empty());
    EXPECT_GE(password.capacity(),length);
}

TEST(WebUI, SessionsAndBackoff) {
    using namespace std::chrono_literals;
    const auto start_time = web::Clock::now();
    web::Sessions sessions(10,15);
    const auto first = sessions.issue(start_time);
    EXPECT_EQ(first.size(),64u);
    EXPECT_EQ(sessions.csrf(first,start_time+8s).size(),64u);
    EXPECT_TRUE(sessions.csrf(first,start_time+15s).empty());
    const auto next = sessions.issue(start_time);
    EXPECT_TRUE(sessions.csrf(next,start_time+10s).empty());
    const auto oldest = sessions.issue(start_time);
    for (int i=0;i<8;++i) sessions.issue(start_time+1s);
    EXPECT_TRUE(sessions.csrf(oldest,start_time+2s).empty());
    web::Attempts attempts;
    for (int i=0;i<5;++i) attempts.failed("one",start_time);
    EXPECT_EQ(attempts.retry_after("two",start_time),30);
    EXPECT_EQ(attempts.retry_after("one",start_time+30s),0);
    attempts.failed("one",start_time+30s);
    EXPECT_EQ(attempts.retry_after("two",start_time+30s),60);
    attempts.succeeded("two");
    EXPECT_EQ(attempts.retry_after("one",start_time+30s),60);
    EXPECT_EQ(attempts.retry_after("two",start_time+30s),0);
}

TEST_F(State, WebUIStaticContainment) {
    std::ofstream(root+"/index.html") << "spa";
    std::filesystem::create_symlink("/etc/passwd",root+"/unsafe.js");
    std::filesystem::create_directory_symlink("/tmp",root+"/link");
    EXPECT_EQ(web::static_file(root,"/view/console").body,"spa");
    EXPECT_EQ(web::static_file(root,"/unsafe.js").code,404);
    EXPECT_EQ(web::static_file(root,"/link/index.html").code,404);
    for (auto path_name : {"/../x.js","/%2e%2e/x.js","//x.js","/x\\a","/.hidden"})
        EXPECT_EQ(web::static_file(root,path_name).code,400);
}
} // namespace
} // namespace ns
