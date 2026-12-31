#include "main/terminal_qr.hpp"
#include "media/images.hpp"
#include <gtest/gtest.h>
#include <png.h>
#include <algorithm>
#include <vector>

namespace ns {
namespace {
// Only geometric registration marks, no payload or saved images.
std::string marks(bool damaged = false, bool rounded = false) {
    constexpr int size = 196;
    const int n = rounded ? 37 : 41;
    const int padding = rounded ? 8 : 16;
    const auto edge = [=](int index) { return padding+index*(size-2*padding)/n; };
    png_image image{};
    image.version = PNG_IMAGE_VERSION;
    image.width = image.height = size;
    image.format = PNG_FORMAT_GRAY;
    std::vector<unsigned char> pixels(size*size,255);
    for (int y=0; y<n; ++y) for (int x=0; x<n; ++x) {
        const int i=x>=n-7 ? x-(n-7) : x, j=y>=n-7 ? y-(n-7) : y;
        const int d2 = (i-3)*(i-3)+(j-3)*(j-3);
        const bool finder = i<7 && j<7 && (x<7 || y<7) &&
            (rounded ? d2<=1 || (d2>=8 && d2<=10) : std::max(std::abs(i-3),std::abs(j-3))!=2);
        const bool timing = (x==6 && !(y%2) && y>=8 && y<n-8) || (y==6 && !(x%2) && x>=8 && x<n-8);
        if (!(finder || timing) || (damaged && x==3 && y==3)) continue;
        for (int k=edge(y); k<edge(y+1); ++k) for (int l=edge(x); l<edge(x+1); ++l)
            pixels[k*size+l]=0;
    }
    png_alloc_size_t bytes = 0;
    if (!png_image_write_to_memory(&image,nullptr,&bytes,0,pixels.data(),0,nullptr)) return {};
    std::string buffer(bytes,0);
    if (!png_image_write_to_memory(&image,buffer.data(),&bytes,0,pixels.data(),0,nullptr)) return {};
    buffer.resize(bytes);
    return media::encode(buffer);
}
TEST(Login, OnlyBoundedCompleteFinderPatternsFitTheTerminal) {
    const auto input = marks();
    const auto output = terminal_qr(input,80,32);
    EXPECT_EQ(std::count(output.begin(),output.end(),'\n'),25);
    EXPECT_EQ(output.find(input),std::string::npos);
    EXPECT_EQ(terminal_qr(input,49,32).find("窗口过小"),0u);
    EXPECT_EQ(terminal_qr(input,80,23).find("窗口过小"),0u);
    EXPECT_TRUE(terminal_qr(marks(true),80,32).empty());
    const auto rounded = terminal_qr(marks(false,true),80,30);
    EXPECT_EQ(std::count(rounded.begin(),rounded.end(),'\n'),23);
    EXPECT_TRUE(terminal_qr(marks(true,true),80,30).empty());
    EXPECT_TRUE(terminal_qr("not a picture",80,32).empty());
    EXPECT_TRUE(terminal_qr("YWJj",80,32).empty());
}
TEST(WebUI, PlainLogUsesOnlyCompactMarks) {
    auto text = terminal_qr(marks(false,true),80,30,true);
    EXPECT_EQ(std::count(text.begin(),text.end(),'\n'),23);
    EXPECT_EQ(text.find_first_of("\r\033"),text.npos);
    EXPECT_NE(text.find("█"),text.npos);
    EXPECT_TRUE(terminal_qr(marks(true),80,30,true).empty());
}
} // namespace
} // namespace ns
