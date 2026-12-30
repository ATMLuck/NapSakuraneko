#include "media/images.hpp"

#include <array>
#include <cerrno>
#include <csetjmp>
#include <cstdio>
#include <memory>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <jpeglib.h>
#include <png.h>
#include <openssl/evp.h>
#include <openssl/rand.h>

namespace ns::media {
namespace {
void require(bool ok) {
    if (!ok) throw Error::Invalid;
}
bool dimensions(unsigned w, unsigned h) {
    return w && h && w <= 8192 && h <= 8192 && w * h <= 20000000;
}

struct Png {
    png_image image{};
    ~Png() { png_image_free(&image); }
};
Info png(std::string_view bytes) {
    require(bytes.ends_with(std::string_view("\0\0\0\0IEND\xae\x42\x60\x82",12)));
    Png state;
    auto& image = state.image;
    image.version = PNG_IMAGE_VERSION;
    require(png_image_begin_read_from_memory(&image,bytes.data(),bytes.size()) != 0);
    require(dimensions(image.width,image.height));
    image.format = PNG_FORMAT_RGBA;
    auto pixels = std::make_unique_for_overwrite<png_byte[]>(PNG_IMAGE_SIZE(image));
    require(png_image_finish_read(&image,nullptr,pixels.get(),0,nullptr) != 0);
    return {"png",image.width,image.height};
}

struct Jpeg {
    jpeg_decompress_struct decoder{};
    jpeg_error_mgr error{};
    std::jmp_buf failed;
    ~Jpeg() { jpeg_destroy_decompress(&decoder); }
};
void invalid_jpeg(j_common_ptr c) {
    std::longjmp(static_cast<Jpeg*>(c->client_data)->failed,1);
}
Info jpeg(std::string_view bytes) {
    require(bytes.ends_with("\xff\xd9"));
    // Keep all libjpeg state outside the setjmp frame. No C++ objects are
    // constructed between setjmp and the last possible error callback.
    auto state = std::make_unique<Jpeg>();
    auto* d = &state->decoder;
    d->err = jpeg_std_error(&state->error);
    d->client_data = state.get();
    state->error.error_exit = invalid_jpeg;
    state->error.emit_message = [](j_common_ptr c, int level) {
        if (level < 0) invalid_jpeg(c);
    };
    if (setjmp(state->failed)) throw Error::Invalid;
    jpeg_create_decompress(d);
    jpeg_mem_src(d,reinterpret_cast<const unsigned char*>(bytes.data()),bytes.size());
    require(jpeg_read_header(d,TRUE) == JPEG_HEADER_OK && dimensions(d->image_width,d->image_height));
    d->scale_num = 1;
    d->scale_denom = 8;
    require(jpeg_start_decompress(d));
    auto row = d->mem->alloc_sarray(reinterpret_cast<j_common_ptr>(d),JPOOL_IMAGE,
                                    d->output_width * static_cast<unsigned>(d->output_components),1);
    while (d->output_scanline < d->output_height) require(jpeg_read_scanlines(d,row,1) == 1);
    require(jpeg_finish_decompress(d));
    return {"jpg",d->image_width,d->image_height};
}

std::string hex(const unsigned char* data, std::size_t length) {
    constexpr std::string_view alphabet = "0123456789abcdef";
    std::string result;
    for (std::size_t i=0; i<length; ++i) {
        result += alphabet[data[i] >> 4];
        result += alphabet[data[i] & 15];
    }
    return result;
}

struct File {
    int fd;
    ~File() { if (fd >= 0) ::close(fd); }
};
} // namespace

Info inspect(std::string_view bytes) {
    if (bytes.starts_with("\x89PNG\r\n\x1a\n")) return png(bytes);
    if (bytes.starts_with("\xff\xd8")) return jpeg(bytes);
    throw Error::Unsupported;
}

std::string decode(std::string_view encoded, std::size_t limit) {
    require(!encoded.empty() && encoded.size() % 4 == 0 &&
            encoded.size() <= ((limit+2)/3)*4 && encoded.size() <= 90000000);
    auto padding = encoded.ends_with("==") ? 2u : encoded.ends_with("=") ? 1u : 0u;
    auto length = encoded.size()/4*3;
    require(length-padding <= limit);
    constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (char c : encoded.substr(0,encoded.size()-padding)) require(alphabet.find(c) != alphabet.npos);
    auto last = alphabet.find(encoded[encoded.size()-padding-1]);
    require((last & (padding == 2 ? 15u : padding == 1 ? 3u : 0u)) == 0);
    std::string bytes(length,'\0');
    auto n = EVP_DecodeBlock(reinterpret_cast<unsigned char*>(bytes.data()),
                             reinterpret_cast<const unsigned char*>(encoded.data()),static_cast<int>(encoded.size()));
    require(n == static_cast<int>(length));
    bytes.resize(length-padding);
    return bytes;
}

std::string encode(std::string_view bytes) {
    require(!bytes.empty() && bytes.size() <= 67108864);
    std::string out(4*((bytes.size()+2)/3)+1,'\0');
    auto n = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(out.data()),
                             reinterpret_cast<const unsigned char*>(bytes.data()),static_cast<int>(bytes.size()));
    require(n > 0);
    out.resize(static_cast<std::size_t>(n));
    return out;
}

std::string digest(std::string_view bytes) {
    std::array<unsigned char,32> data{};
    if (!EVP_Digest(bytes.data(),bytes.size(),data.data(),nullptr,EVP_sha256(),nullptr))
        throw Error::Unavailable;
    return hex(data.data(),data.size());
}

void initialize(const std::filesystem::path& directory) {
    if (::mkdir(directory.c_str(),0700) && errno != EEXIST) throw std::runtime_error("media directory");
    struct stat s{};
    if (::lstat(directory.c_str(),&s) || !S_ISDIR(s.st_mode) || s.st_uid != geteuid() || (s.st_mode & 0077))
        throw std::runtime_error("unsafe media directory");
    for (const auto& entry : std::filesystem::directory_iterator(directory)) {
        auto file = entry.path().filename().string();
        if (file.size() == 36 && (file.ends_with(".bin") || file.ends_with(".png") || file.ends_with(".jpg")) &&
            file.find_first_not_of("0123456789abcdef") == 32 && ::unlink(entry.path().c_str()))
            throw std::runtime_error("media cleanup");
    }
}

Batch::~Batch() {
    for (const auto& handle : handles_) ::unlink((directory_/handle).c_str());
}
std::string Batch::allocate(std::string_view extension) {
    require(extension == "bin" || extension == "png" || extension == "jpg");
    std::array<unsigned char,16> random{};
    if (RAND_bytes(random.data(),random.size()) != 1) throw Error::Unavailable;
    auto handle = hex(random.data(),random.size()) + "." + std::string(extension);
    handles_.push_back(handle);
    return handle;
}
std::string Batch::write(std::string_view bytes, const Info& info) {
    auto handle = allocate(info.extension);
    File f{::open((directory_/handle).c_str(),O_CREAT|O_EXCL|O_NOFOLLOW|O_WRONLY|O_CLOEXEC,0600)};
    if (f.fd < 0) {
        handles_.pop_back(); // An existing file never belongs to this batch.
        throw Error::Unavailable;
    }
    while (!bytes.empty()) {
        auto n = ::write(f.fd,bytes.data(),bytes.size());
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) throw Error::Unavailable;
        bytes.remove_prefix(static_cast<std::size_t>(n));
    }
    return handle;
}
std::string Batch::read(std::size_t index, std::size_t expected) const {
    File f{::open((directory_/handles_.at(index)).c_str(),O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC)};
    struct stat s{};
    require(f.fd >= 0 && !fstat(f.fd,&s) && S_ISREG(s.st_mode) && s.st_nlink == 1 &&
            s.st_uid == geteuid() && !(s.st_mode & 0077) && s.st_size == static_cast<off_t>(expected));
    std::string bytes(expected,'\0');
    std::size_t total{};
    while (total < bytes.size()) {
        auto n = ::read(f.fd,bytes.data()+total,bytes.size()-total);
        if (n < 0 && errno == EINTR) continue;
        require(n > 0);
        total += static_cast<std::size_t>(n);
    }
    return bytes;
}
} // namespace ns::media
