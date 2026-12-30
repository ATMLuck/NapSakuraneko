#include "qq/framing.hpp"
#include <sys/random.h>

namespace ns {
namespace {
void require(bool ok) {
    if (!ok) throw std::invalid_argument("invalid IPC frame");
}
}

std::string nonce() {
    std::array<unsigned char, 16> bytes{};
    if (::getrandom(bytes.data(), bytes.size(), 0) != static_cast<ssize_t>(bytes.size()))
        throw std::runtime_error("random source unavailable");
    std::string out;
    constexpr std::string_view digits = "0123456789abcdef";
    for (auto b : bytes) {
        out += digits[b >> 4];
        out += digits[b & 15];
    }
    return out;
}

std::size_t length(Header h) {
    std::size_t n = 0;
    for (auto b : h) n = n * 256 + b;
    require(n > 0 && n <= max_frame);
    return n;
}

std::string frame(const Json& value) {
    require(value.is_object());
    auto body = value.dump();
    require(body.size() <= max_frame);
    std::string encoded(4, '\0');
    for (unsigned i = 0; i < 4; ++i)
        encoded[i] = static_cast<char>((body.size() >> (24 - 8 * i)) & 255);
    return encoded + body;
}

} // namespace ns
