#include "main/terminal_qr.hpp"
#include "media/images.hpp"
#include <png.h>
#include <algorithm>
#include <array>
#include <vector>

namespace ns {
namespace {
constexpr int edge = 196, margin = 4;
struct Capture {
    png_image png{};
    std::vector<unsigned char> pixels;
    ~Capture() { png_image_free(&png); }
    bool load(std::string_view bytes) {
        png.version = PNG_IMAGE_VERSION;
        if (!png_image_begin_read_from_memory(&png,bytes.data(),bytes.size()) ||
            png.width != edge || png.height != edge) return false;
        png.format = PNG_FORMAT_GA;
        pixels.resize(PNG_IMAGE_SIZE(png));
        return png_image_finish_read(&png,nullptr,pixels.data(),0,nullptr) != 0;
    }
    bool black(int x, int y) const {
        const auto i = static_cast<std::size_t>((y * edge + x)*2);
        return (255-pixels[i])*pixels[i+1] > 127*255;
    }
};
} // namespace

std::string terminal_qr(std::string_view encoded, int columns, int rows, bool plain) {
    Capture capture;
    try {
        if (!capture.load(media::decode(encoded,192*1024))) return {};
    } catch (Error) { return {}; }
    int left=edge, top=edge, right=-1, bottom=-1;
    for (int y=0; y<edge; ++y) for (int x=0; x<edge; ++x) {
        if (!capture.black(x,y)) continue;
        left = std::min(x,left);
        top = std::min(y,top);
        right = std::max(x,right);
        bottom = std::max(y,bottom);
    }
    const int width = right-left+1, height = bottom-top+1;
    if (width < 42 || std::abs(width-height)>2) return {};
    // Sample modules, never decode the challenge. Validate all three finder
    // patterns and both timing lines before drawing any part of the capture.
    for (int n=21; n*2<=std::min(width,height); n+=4) {
        const auto sample = [&](int x,int y) {
            return x>=0 && y>=0 && x<n && y<n &&
                capture.black(left+(2*x+1)*width/(2*n),top+(2*y+1)*height/(2*n));
        };
        bool square=true, valid=true;
        std::array<std::array<int,4>,3> rings{};
        const auto finder = [](int i,int j) { return std::max(std::abs(i-3),std::abs(j-3)) != 2; };
        for (int i=0; i<7; ++i) for (int j=0; j<7; ++j) {
            const auto ring = std::max(std::abs(i-3),std::abs(j-3));
            const bool tl=sample(i,j), tr=sample(n-1-i,j), bl=sample(i,n-1-j);
            if (tl!=finder(i,j) || tr!=tl || bl!=tl) square=false;
            rings[0][ring]+=tl;
            rings[1][ring]+=tr;
            rings[2][ring]+=bl;
        }
        // QQ 3.2.36 draws circular finders. Normalize only their fixed
        // locations after matching all three rings and both timing lines.
        if (!square && (n!=37 || !std::all_of(rings.begin(),rings.end(),[](const auto& r) {
            return r == std::array{1,4,4,12};
        }))) continue;
        for (int i=8; i<n-8 && valid; ++i)
            valid = sample(i,6)==(i%2==0) && sample(6,i)==(i%2==0);
        if (!valid) continue;
        if (columns<=n+2*margin || rows<(n+2*margin+1)/2+3)
            return "窗口过小。请放大到至少 "+std::to_string(n+2*margin+1)+" 列、"+
                std::to_string((n+2*margin+1)/2+3)+" 行。";
        const auto module = [&](int x,int y) {
            if (x<0 || y<0 || x>=n || y>=n) return false;
            if (x<7 && y<7) return finder(x,y);
            if (x>=n-7 && y<7) return finder(n-x-1,y);
            if (x<7 && y>=n-7) return finder(x,n-y-1);
            return sample(x,y);
        };
        std::string out;
        for (int y=-margin; y<n+margin; y+=2) {
            if (!plain) out += "\033[30;107m";
            for (int x=-margin; x<n+margin; ++x) {
                const bool upper=module(x,y), lower=module(x,y+1);
                out += upper ? (lower ? "█" : "▀") : (lower ? "▄" : " ");
            }
            out += plain ? "\n" : "\033[0m\r\n";
        }
        return out;
    }
    return {};
}
} // namespace ns
