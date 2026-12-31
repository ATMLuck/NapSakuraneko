#pragma once
#include <string>
#include <string_view>

namespace ns {
// Empty if the bounded client capture has no recognizable registration marks.
std::string terminal_qr(std::string_view encoded, int columns, int rows, bool plain = false);
}
