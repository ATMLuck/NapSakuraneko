#include "webui/auth.hpp"
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <algorithm>
#include <filesystem>
#include <fstream>

namespace ns::web {
using namespace std::chrono;
namespace {
KeyBytes hash(std::string_view password, const KeyBytes& salt) {
    KeyBytes key{};
    if (EVP_PBE_scrypt(password.data(),password.size(),salt.data(),salt.size(),
                       32768,8,1,64*1024*1024,key.data(),key.size()) != 1)
        throw std::runtime_error("scrypt unavailable");
    return key;
}
KeyBytes random_key() {
    KeyBytes bytes{};
    if (RAND_bytes(bytes.data(),static_cast<int>(bytes.size())) != 1)
        throw std::runtime_error("random source unavailable");
    return bytes;
}
} // namespace

void wipe(std::string& value) noexcept {
    OPENSSL_cleanse(value.data(),value.size());
    value.clear();
}
std::string random_hex(std::size_t bytes) {
    auto key = random_key();
    const char* digits = "0123456789abcdef";
    std::string out;
    out.reserve(2*bytes);
    for (std::size_t i=0; i<bytes; ++i) {
        out += digits[key.at(i)>>4];
        out += digits[key[i]&15];
    }
    OPENSSL_cleanse(key.data(),key.size());
    return out;
}
bool equal(std::string_view a, std::string_view b) {
    return a.size()==b.size() && CRYPTO_memcmp(a.data(),b.data(),a.size())==0;
}
bool valid_username(std::string_view name) {
    return name.size()>=3 && name.size()<=32 &&
        name.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")==name.npos;
}
bool valid_password(std::string_view s) {
    // JSON parsing has already validated UTF-8. Count code points, not bytes.
    return s.size()<=256 && s.find('\0')==s.npos &&
        std::count_if(s.begin(),s.end(),[](unsigned char c){return (c&0xc0)!=0x80;})>=10;
}
Administrator derive(const std::string& name, std::string_view password) {
    if (!valid_username(name) || !valid_password(password)) throw std::invalid_argument("credentials");
    Administrator admin{name,random_key()};
    admin.hash = hash(password,admin.salt);
    return admin;
}
bool verify(const Administrator& admin, std::string_view password) {
    auto key = hash(password,admin.salt);
    const bool ok = CRYPTO_memcmp(key.data(),admin.hash.data(),key.size())==0;
    OPENSSL_cleanse(key.data(),key.size());
    return ok;
}

std::string setup_code(bool& generated) {
    constexpr auto path = "/run/secrets/webui_setup_code";
    generated = !std::filesystem::exists(path);
    if (generated) {
        auto code = random_hex(16);
        for (auto i : {24,16,8}) code.insert(i,"-");
        return code;
    }
    std::ifstream file(path,std::ios::binary);
    std::string value(131,'\0');
    file.read(value.data(),static_cast<std::streamsize>(value.size()));
    const auto len = file.gcount();
    if (file.eof() && !file.bad() && len>0) {
        value.resize(static_cast<std::size_t>(len));
        if (value.ends_with('\n')) value.pop_back();
        if (value.ends_with('\r')) value.pop_back();
        if (value.size()>=16 && value.size()<=128 &&
            std::all_of(value.begin(),value.end(),[](unsigned char c){return c>=33 && c<=126;}))
            return value;
    }
    wipe(value);
    throw std::runtime_error("invalid setup secret");
}

void Sessions::expire(Clock::time_point now) {
    std::erase_if(sessions_,[&](const auto& pair) {
        const auto& session = pair.second;
        return now-session.created>=lifetime_ || now-session.seen>=idle_;
    });
}
std::string Sessions::issue(Clock::time_point now) {
    expire(now);
    if (sessions_.size()>=8) {
        sessions_.erase(std::min_element(sessions_.begin(),sessions_.end(),[](auto& a,auto& b){
            return a.second.seen<b.second.seen;
        }));
    }
    auto id = random_hex(32);
    sessions_.emplace(id,Session{random_hex(32),now,now});
    return id;
}
std::string Sessions::csrf(const std::string& token, Clock::time_point now) {
    expire(now);
    const auto it = sessions_.find(token);
    if (it==sessions_.end()) return {};
    it->second.seen = now;
    return it->second.csrf;
}
void Attempts::Window::fail(Clock::time_point now) {
    if (now-last>10min) failures = 0;
    last = now;
    failures = std::min(failures+1,9u);
    if (failures>=5) until = now+seconds(std::min(300,30<<(failures-5)));
}
int Attempts::retry_after(const std::string& ip, Clock::time_point now) const {
    auto until = global_.until;
    if (const auto it=sources_.find(ip); it!=sources_.end()) until=std::max(until,it->second.until);
    return until>now ? static_cast<int>(ceil<seconds>(until-now).count()) : 0;
}
void Attempts::failed(const std::string& ip, Clock::time_point now) {
    global_.fail(now);
    std::erase_if(sources_,[&](auto& p){return now-p.second.last>10min;});
    if (sources_.size()<1024 || sources_.contains(ip)) sources_[ip].fail(now);
}
void Attempts::succeeded(const std::string& ip) {
    sources_.erase(ip);
    global_ = {};
}
} // namespace ns::web
