#include "transport/beast_wire.hpp"
namespace ns {
std::shared_ptr<Wire> plain_wire(io::io_context& io, const Config& cfg) {
    return std::make_shared<BeastWire<false>>(io, cfg);
}
} // namespace ns
