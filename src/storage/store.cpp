#include "storage/store.hpp"
#include <nlohmann/json.hpp>
#include <sqlite3.h>
#include <cstring>
#include <sys/stat.h>
#include <limits>
#include <utility>

namespace ns {
namespace {
using Json = nlohmann::json;
void require(bool ok) {
    if (!ok) throw std::runtime_error("state database error");
}
sqlite3* open_db(const std::string& path) {
    sqlite3* db{};
    if (sqlite3_open_v2(path.c_str(), &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr) != SQLITE_OK) {
        sqlite3_close(db);
        throw std::runtime_error("cannot open state database");
    }
    return db;
}
void execute(sqlite3* db, const char* sql) {
    require(sqlite3_exec(db, sql, nullptr, nullptr, nullptr) == SQLITE_OK);
}
struct Transaction {
    sqlite3* db;
    explicit Transaction(sqlite3* handle) : db(handle) { execute(db, "BEGIN IMMEDIATE"); }
    void commit() {
        execute(db, "COMMIT");
        db = nullptr;
    }
    ~Transaction() {
        if (db) sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr);
    }
};

class Statement {
    sqlite3_stmt* stmt_{};
    void bind(int index, Seconds n) { require(sqlite3_bind_int64(stmt_, index, n) == SQLITE_OK); }
    void bind(int index, const KeyBytes& bytes) {
        require(sqlite3_bind_blob64(stmt_,index,bytes.data(),bytes.size(),SQLITE_TRANSIENT) == SQLITE_OK);
    }
    void bind(int index, std::string_view s) {
        require(sqlite3_bind_text64(stmt_, index, s.data(), s.size(), SQLITE_TRANSIENT, SQLITE_UTF8) == SQLITE_OK);
    }
public:
    Statement(sqlite3* db, const char* sql) {
        require(sqlite3_prepare_v2(db, sql, -1, &stmt_, nullptr) == SQLITE_OK);
    }
    Statement(const Statement&) = delete;
    Statement& operator=(const Statement&) = delete;
    ~Statement() { sqlite3_finalize(stmt_); }
    template<typename... T> bool row(const T&... args) {
        int i = 0;
        (bind(++i, args), ...);
        const int rc = sqlite3_step(stmt_);
        require(rc == SQLITE_ROW || rc == SQLITE_DONE);
        return rc == SQLITE_ROW;
    }
    Seconds integer(int i = 0) { return sqlite3_column_int64(stmt_, i); }
    KeyBytes key(int i) {
        KeyBytes bytes{};
        require(sqlite3_column_type(stmt_,i)==SQLITE_BLOB &&
                sqlite3_column_bytes(stmt_,i)==static_cast<int>(bytes.size()));
        std::memcpy(bytes.data(),sqlite3_column_blob(stmt_,i),bytes.size());
        return bytes;
    }
    std::string text(int i) {
        auto p = sqlite3_column_text(stmt_, i);
        require(p != nullptr);
        return {reinterpret_cast<const char*>(p), static_cast<std::size_t>(sqlite3_column_bytes(stmt_, i))};
    }
    Mapping mapping() {
        return {static_cast<MessageId>(integer()), {integer(1) ? Channel::Group : Channel::Private,
                text(2), text(3)}, text(4), integer(5) != 0, integer(6) != 0};
    }
};
constexpr auto schema = R"sql(
CREATE TABLE account_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1), account TEXT NOT NULL, next_id INTEGER NOT NULL);
CREATE TABLE message_map(
 id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 2147483647), kind INTEGER NOT NULL,
 peer TEXT NOT NULL, native_peer TEXT NOT NULL, native TEXT NOT NULL,
 outgoing INTEGER NOT NULL, recalled INTEGER NOT NULL, written INTEGER NOT NULL, expires INTEGER NOT NULL,
 UNIQUE(kind,peer,native));
CREATE INDEX mapping_expiry ON message_map(expires);
CREATE TABLE snapshot(
 id INTEGER PRIMARY KEY REFERENCES message_map(id) ON DELETE CASCADE,
 body TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX snapshot_expiry ON snapshot(expires);
CREATE TABLE operation(
 id TEXT PRIMARY KEY, kind INTEGER NOT NULL, peer TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('prepared','dispatching','rejected','unknown','confirmed')),
 short_id INTEGER, updated INTEGER NOT NULL);
CREATE INDEX operation_age ON operation(updated);
PRAGMA user_version=1;
)sql";

std::string snapshot(const Message& msg) {
    Json parts = Json::array();
    for (const auto& s : msg.segments)
        parts.push_back({static_cast<int>(s.kind), s.kind == Segment::Image ? "" : s.value});
    return Json{{"time", msg.time}, {"sender", msg.sender.uin}, {"nickname", msg.sender.nickname},
                {"card", msg.sender.card}, {"role", msg.sender.role}, {"parts", parts}}.dump();
}
} // namespace

Store::Store(const std::string& file, std::string account, Seconds now, int snapshots, int mappings)
    : db_(open_db(file), sqlite3_close_v2), self_(std::move(account)),
      locked_(!self_.empty()), snapshot_ttl_(86400LL * snapshots), map_ttl_(86400LL * mappings) {
    if (locked_) number(self_);
    if (file != ":memory:") require(::chmod(file.c_str(),0600)==0);
    require(snapshots > 0 && snapshots <= mappings);
    auto db = db_.get();
    require(sqlite3_busy_timeout(db, 1000) == SQLITE_OK);
    execute(db, "PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON");
    execute(db, sqlite3_libversion_number() >= 3051003 ? "PRAGMA journal_mode=WAL" : "PRAGMA journal_mode=DELETE");
    Transaction tx(db);
    int revision;
    {
        Statement version(db, "PRAGMA user_version");
        require(version.row() && version.integer() >= 0 && version.integer() <= 3);
        revision = static_cast<int>(version.integer());
    }
    if (revision == 0) {
        execute(db, schema);
        Statement(db, "INSERT INTO account_state VALUES(1,?,1)").row(self_);
    }
    if (revision < 2) {
        execute(db, "ALTER TABLE operation ADD COLUMN is_recall INTEGER NOT NULL DEFAULT 0;"
                    "CREATE UNIQUE INDEX recall_once ON operation(short_id) "
                    "WHERE is_recall=1 AND state<>'rejected'; PRAGMA user_version=2");
    }
    if (revision < 3) {
        execute(db, "ALTER TABLE account_state ADD COLUMN require_login INTEGER NOT NULL DEFAULT 0;"
                    "CREATE TABLE webui_admin(id INTEGER PRIMARY KEY CHECK(id=1),"
                    "username TEXT NOT NULL,kdf TEXT NOT NULL,params TEXT NOT NULL,"
                    "salt BLOB NOT NULL CHECK(length(salt)=32),"
                    "password_hash BLOB NOT NULL CHECK(length(password_hash)=32),updated_at INTEGER NOT NULL);"
                    "PRAGMA user_version=3");
    }
    {
        Statement identity(db, "SELECT account,require_login FROM account_state WHERE singleton=1");
        require(identity.row());
        const auto stored = identity.text(0);
        require_login_ = identity.integer(1) != 0;
        if (!stored.empty()) {
            number(stored);
            require(!locked_ || stored == self_);
            self_ = stored;
        } else if (locked_) {
            Statement(db,"UPDATE account_state SET account=?,require_login=0").row(self_);
            require_login_ = false;
        }
    }
    execute(db, "CREATE INDEX IF NOT EXISTS private_incoming ON message_map(peer,id DESC) "
                "WHERE kind=0 AND outgoing=0 AND recalled=0 AND native_peer<>''");
    execute(db, "CREATE TABLE IF NOT EXISTS native_sequence("
                "id INTEGER PRIMARY KEY REFERENCES message_map(id) ON DELETE CASCADE,"
                "seq TEXT NOT NULL, sent INTEGER NOT NULL);"
                "CREATE INDEX IF NOT EXISTS by_sequence ON native_sequence(seq,sent)");
    execute(db, "UPDATE operation SET state='rejected' WHERE state='prepared';"
                "UPDATE operation SET state='unknown' WHERE state='dispatching'");
    Statement(db, "UPDATE message_map SET expires=min(expires,written+?)").row(map_ttl_);
    Statement(db, "UPDATE snapshot SET expires=min(expires,(SELECT written FROM message_map WHERE id=snapshot.id)+?)")
        .row(snapshot_ttl_);
    tx.commit();
    purge(now);
}
Store::~Store() = default;

void Store::bind(std::string account) {
    number(account);
    require(!locked_ && self_.empty());
    auto db = db_.get();
    Transaction tx(db);
    Statement(db,"UPDATE account_state SET account=?,require_login=0 WHERE singleton=1 AND account=''").row(account);
    require(sqlite3_changes(db)==1);
    tx.commit();
    self_ = std::move(account);
    require_login_ = false;
}

void Store::unbind() {
    require(!locked_ && !self_.empty());
    auto db = db_.get();
    Transaction tx(db);
    execute(db,"DELETE FROM operation; DELETE FROM native_sequence; DELETE FROM snapshot; DELETE FROM message_map");
    // Do not recycle short IDs. A delayed reference must never select another account's message.
    Statement(db,"UPDATE account_state SET account='',require_login=1 WHERE singleton=1 AND account=?").row(self_);
    require(sqlite3_changes(db)==1);
    tx.commit();
    self_.clear();
    require_login_ = true;
}

namespace {
constexpr auto parameters = R"({"n":32768,"r":8,"p":1})";
}
std::optional<Administrator> Store::administrator() {
    Statement q(db_.get(),"SELECT username,salt,password_hash,kdf,params FROM webui_admin WHERE id=1");
    if (!q.row()) return {};
    require(q.text(3)=="scrypt-v1" && q.text(4)==parameters);
    return Administrator{q.text(0),q.key(1),q.key(2)};
}
void Store::save_admin(const Administrator& admin, Seconds now, bool create) {
    auto db = db_.get();
    Transaction tx(db);
    Statement(db,create ? "INSERT INTO webui_admin VALUES(1,?,'scrypt-v1',?,?,?,?)" :
        "UPDATE webui_admin SET username=?,params=?,salt=?,password_hash=?,updated_at=? WHERE id=1")
        .row(admin.username,parameters,admin.salt,admin.hash,now);
    require(sqlite3_changes(db)==1);
    tx.commit();
}

void Store::purge(Seconds now) {
    auto db = db_.get();
    Transaction tx(db);
    Statement(db, "DELETE FROM snapshot WHERE id IN (SELECT id FROM snapshot WHERE expires<=? LIMIT 512)").row(now);
    Statement(db, "DELETE FROM message_map WHERE id IN (SELECT id FROM message_map WHERE expires<=? LIMIT 512)").row(now);
    Statement(db, "DELETE FROM operation WHERE id IN (SELECT id FROM operation WHERE updated<=? "
                  "AND state NOT IN ('prepared','dispatching') LIMIT 512)").row(now - map_ttl_);
    tx.commit();
}

std::optional<Mapping> Store::locate(MessageId id, Seconds now) {
    Statement q(db_.get(), "SELECT id,kind,peer,native_peer,native,recalled,outgoing FROM message_map WHERE id=? AND expires>?");
    if (q.row(id, now)) return q.mapping();
    return {};
}
std::optional<Mapping> Store::locate(const Peer& p, const std::string& native, Seconds now) {
    Statement q(db_.get(), "SELECT id,kind,peer,native_peer,native,recalled,outgoing FROM message_map "
                           "WHERE kind=? AND peer=? AND native=? AND expires>?");
    if (q.row(p.group(), p.uin, native, now)) return q.mapping();
    return {};
}

std::optional<Mapping> Store::quoted(const Message& msg, Seconds now) {
    if (msg.segments.empty() || msg.segments.front().kind != Segment::Reply) return {};
    const auto& native = msg.segments.front().value;
    if (!native.empty()) {
        if (auto m = locate(msg.peer,native,now)) return m;
    }
    // The quoted copy in records may have its own ID. Never use a sequence
    // alone, or choose between several candidates with the same time.
    if (msg.reply_sequence.empty() || msg.reply_time <= 0) return {};
    Statement q(db_.get(), "SELECT m.id,kind,peer,native_peer,native,recalled,outgoing "
                           "FROM native_sequence s JOIN message_map m ON m.id=s.id "
                           "WHERE s.seq=? AND s.sent=? AND m.kind=? AND m.peer=? AND m.expires>? LIMIT 2");
    if (!q.row(msg.reply_sequence,msg.reply_time,msg.peer.group(),msg.peer.uin,now)) return {};
    auto found = q.mapping();
    if (q.row()) return {};
    return found;
}

Saved Store::insert(const Message& msg, Seconds now, bool recalled) {
    require(!self_.empty());
    auto db = db_.get();
    const auto& p = msg.peer;
    number(p.uin);
    require(!msg.native_id.empty());
    if (auto m = locate(p, msg.native_id, now)) return {m->id, false};
    Statement(db, "DELETE FROM message_map WHERE kind=? AND peer=? AND native=? AND expires<=?")
        .row(p.group(), p.uin, msg.native_id, now);
    Statement next(db, "SELECT next_id FROM account_state");
    require(next.row() && next.integer() > 0 && next.integer() <= std::numeric_limits<MessageId>::max());
    const auto id = static_cast<MessageId>(next.integer());
    execute(db, "UPDATE account_state SET next_id=next_id+1");
    Statement(db, "INSERT INTO message_map VALUES(?,?,?,?,?,?,?,?,?)")
        .row(id, p.group(), p.uin, p.native, msg.native_id, msg.sender.uin == self_, recalled, now, now + map_ttl_);
    if (!recalled) Statement(db, "INSERT INTO snapshot VALUES(?,?,?)").row(id, snapshot(msg), now + snapshot_ttl_);
    if (!recalled && !msg.sequence.empty())
        Statement(db, "INSERT INTO native_sequence VALUES(?,?,?)").row(id,msg.sequence,msg.time);
    return {id, true};
}

Saved Store::receive(const Message& msg, Seconds now) {
    Transaction tx(db_.get());
    auto saved = insert(msg, now, false);
    tx.commit();
    return saved;
}

// Only an incoming private message establishes the native destination.
// Never extend it through our own sends or accept a UID supplied by OneBot.
std::optional<std::string> Store::private_route(const std::string& uin, Seconds now) {
    Statement q(db_.get(), "SELECT native_peer FROM message_map WHERE kind=0 AND peer=? "
                           "AND outgoing=0 AND recalled=0 AND native_peer<>'' AND expires>? ORDER BY id DESC LIMIT 1");
    if (q.row(uin, now)) return q.text(0);
    return {};
}

std::optional<Message> Store::get(MessageId id, Seconds now) {
    auto m = locate(id, now);
    if (!m || m->recalled) return {};
    Statement q(db_.get(), "SELECT body FROM snapshot WHERE id=? AND expires>?");
    if (!q.row(id, now)) return {};
    const auto j = Json::parse(q.text(0));
    Message msg{m->peer, m->native_id, j.at("time"),
                {j.at("sender"), j.at("nickname"), j.at("card"), j.at("role")}, {}};
    for (const auto& s : j.at("parts")) {
        auto k = s.at(0).get<int>();
        require(k >= Segment::Text && k <= Segment::Image);
        msg.segments.push_back({static_cast<Segment::Kind>(k), s.at(1)});
    }
    return msg;
}

bool Store::recall(const Peer& peer, const std::string& native, Seconds now, const std::string& op) {
    auto db = db_.get();
    Transaction tx(db);
    auto m = locate(peer, native, now);
    if (!op.empty()) {
        require(m && m->outgoing);
        Statement(db, "UPDATE operation SET state='confirmed',updated=? WHERE id=? AND short_id=? "
                      "AND is_recall=1 AND state IN ('dispatching','unknown')").row(now,op,m->id);
        require(sqlite3_changes(db) == 1);
    }
    if (!m) insert({peer, native, 0, {}, {}}, now, true);
    else if (!m->recalled) {
        Statement(db, "UPDATE message_map SET recalled=1 WHERE id=?").row(m->id);
        Statement(db, "DELETE FROM snapshot WHERE id=?").row(m->id);
    }
    tx.commit();
    return !m || !m->recalled;
}

bool Store::prepare_recall(const std::string& op, MessageId id, Seconds now) {
    auto db = db_.get();
    Statement(db, "INSERT INTO operation(id,kind,peer,state,short_id,updated,is_recall) "
                  "SELECT ?,kind,peer,'prepared',id,?,1 FROM message_map WHERE id=? AND outgoing=1 "
                  "AND recalled=0 AND expires>? ON CONFLICT(short_id) WHERE is_recall=1 AND state<>'rejected' "
                  "DO NOTHING").row(op,now,id,now);
    return sqlite3_changes(db) == 1;
}

void Store::prepare(const std::string& op, const Peer& peer, Seconds now) {
    require(!self_.empty());
    Statement(db_.get(), "INSERT INTO operation(id,kind,peer,state,updated) VALUES(?,?,?,'prepared',?)")
        .row(op, peer.group(), peer.uin, now);
}
void Store::transition(const std::string& op, const char* state, Seconds now) {
    Statement(db_.get(), "UPDATE operation SET state=?1,updated=?2 WHERE id=?3 AND "
                         "(state='prepared' OR (state='dispatching' AND ?1!='dispatching'))")
        .row(state, now, op);
    require(sqlite3_changes(db_.get()) == 1);
}
void Store::dispatch(const std::string& op, Seconds now) { transition(op, "dispatching", now); }
void Store::finish(const std::string& op, bool uncertain, Seconds now) {
    transition(op, uncertain ? "unknown" : "rejected", now);
}
MessageId Store::confirm(const std::string& op, const Message& msg, Seconds now) {
    auto db = db_.get();
    require(msg.sender.uin == self_);
    Transaction tx(db);
    auto saved = insert(msg, now, false);
    Statement(db, "UPDATE operation SET state='confirmed',short_id=?,updated=? WHERE id=? AND kind=? "
                    "AND peer=? AND is_recall=0 AND state IN ('dispatching','unknown') AND EXISTS "
                  "(SELECT 1 FROM message_map WHERE id=? AND outgoing=1 AND recalled=0)")
        .row(saved.id, now, op, msg.peer.group(), msg.peer.uin, saved.id);
    require(sqlite3_changes(db) == 1);
    tx.commit();
    return saved.id;
}
} // namespace ns
