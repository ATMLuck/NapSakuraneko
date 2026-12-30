#include "transport/beast_wire.hpp"
namespace ns {
std::shared_ptr<Wire> tls_wire(io::io_context& io, const Config& cfg, io::ssl::context& ctx) {
    return std::make_shared<BeastWire<true>>(io, cfg, ctx);
}
} // namespace ns
