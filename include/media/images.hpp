#pragma once
#include "domain/message.hpp"

#include <filesystem>
#include <string_view>

namespace ns::media {
struct Info {
    std::string extension;
    unsigned width, height;
};
Info inspect(std::string_view bytes);
std::string decode(std::string_view encoded, std::size_t limit);
std::string encode(std::string_view bytes);
std::string digest(std::string_view bytes);

void initialize(const std::filesystem::path& directory);

// A batch owns only randomly named files allocated for one message.
// Filesystem I/O and cleanup run on a media worker.
class Batch {
public:
    explicit Batch(std::filesystem::path directory) : directory_(std::move(directory)) {}
    Batch(const Batch&) = delete;
    Batch& operator=(const Batch&) = delete;
    ~Batch();
    std::string allocate(std::string_view extension);
    std::string write(std::string_view bytes, const Info& info);
    std::string read(std::size_t index, std::size_t expected) const;
private:
    std::filesystem::path directory_;
    std::vector<std::string> handles_;
};
} // namespace ns::media
