#include "webui/server.hpp"
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace ns::web {
namespace {
struct Descriptor {
    int fd;
    explicit Descriptor(int value): fd(value) {}
    Descriptor(const Descriptor&) = delete;
    ~Descriptor() { if (fd>=0) ::close(fd); }
};
std::string mime(std::string_view extension) {
    if (extension==".html") return "text/html; charset=utf-8";
    if (extension==".js" || extension==".mjs") return "text/javascript; charset=utf-8";
    if (extension==".css") return "text/css; charset=utf-8";
    if (extension==".svg") return "image/svg+xml";
    if (extension==".png") return "image/png";
    if (extension==".jpg" || extension==".jpeg") return "image/jpeg";
    if (extension==".webp") return "image/webp";
    if (extension==".ico") return "image/x-icon";
    if (extension==".woff2") return "font/woff2";
    return {};
}
} // namespace

Reply static_file(const std::string& root, const std::string& path) {
    if (!path.starts_with('/') || path.find_first_not_of(
        "/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-") != path.npos ||
        path.find("/.")!=path.npos || path.find("//")!=path.npos) return error(400,"invalid_path");
    // Resolve each component through an already-open directory. Reject links even within the root.
    std::string name = path.substr(1);
    if (name.find('.',name.rfind('/')+1)==name.npos) name = "index.html";
    const auto type = mime(std::string_view(name).substr(name.rfind('.')));
    const auto missing = [] { return error(404,"not_found"); };
    if (type.empty()) return missing();
    constexpr int flags = O_CLOEXEC|O_NOFOLLOW|O_RDONLY|O_NONBLOCK;
    Descriptor dir(::open(root.c_str(),flags|O_DIRECTORY));
    if (dir.fd<0) return missing();
    for (;;) {
        const auto slash = name.find('/');
        if (slash==name.npos) break;
        const int next = ::openat(dir.fd,name.substr(0,slash).c_str(),flags|O_DIRECTORY);
        if (next<0) return missing();
        ::close(dir.fd);
        dir.fd = next;
        name.erase(0,slash+1);
    }
    Descriptor file(::openat(dir.fd,name.c_str(),flags));
    struct stat info{};
    if (file.fd<0 || ::fstat(file.fd,&info) || !S_ISREG(info.st_mode) ||
        info.st_size<0 || info.st_size>8*1024*1024) return missing();
    std::string data(static_cast<std::size_t>(info.st_size),'\0');
    std::size_t pos = 0;
    while (pos<data.size()) {
        const auto n = ::read(file.fd,data.data()+pos,data.size()-pos);
        if (n<0 && errno==EINTR) continue;
        if (n<=0) return missing();
        pos += static_cast<std::size_t>(n);
    }
    return {200,std::move(data),type};
}
} // namespace ns::web
