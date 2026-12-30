#pragma once
#include <nlohmann/json.hpp>
#include <array>
#include <string_view>

namespace ns {
using Json = nlohmann::json;
inline constexpr std::size_t max_frame = 1024 * 1024;
using Header = std::array<unsigned char, 4>;
std::string frame(const Json& value);
std::size_t length(Header header);
std::string nonce();

} // namespace ns
