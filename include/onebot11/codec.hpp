#pragma once

#include "domain/message.hpp"
#include <nlohmann/json.hpp>

namespace ns::ob {
using Json = nlohmann::json;
struct Request {
    Command command;
    std::string echo; // validated JSON slice, empty iff absent
    Error error = Error::Ok;
};

Json parse(std::string_view frame);
Request decode(std::string_view frame, const std::string& self);
std::vector<Segment> segments(const Json& message, bool literal = false);
std::string raw(const std::vector<Segment>& parts);
std::string response(const Request& request, Error error, Json data = nullptr);
Json status(Status state);
Json recalled(const std::string& self, Seconds time, const Peer& peer, MessageId id,
              const std::string& sender, const std::string& actor);
Json connect(const std::string& self, Seconds time);
Json heartbeat(const std::string& self, Seconds time, int interval, Status state);
Json message(const std::string& self, MessageId id, const Message& msg, bool query = false);
} // namespace ns::ob
