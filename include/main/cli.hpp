#pragma once
#include <filesystem>
#include <string_view>

namespace ns {
int cli(const std::filesystem::path& root, std::string_view command, std::string_view option);
}
