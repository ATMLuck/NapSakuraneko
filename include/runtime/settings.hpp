#pragma once
#include "runtime/config.hpp"
#include <filesystem>
#include <nlohmann/json.hpp>

namespace ns {
// Only explicitly managed deployments have a writable overlay. The seed stays
// read-only and owns the filesystem paths, identity and HTTP security policy.
class Settings {
    using Json = nlohmann::json;
    Json seed_, defaults_, saved_, active_;
    std::filesystem::path directory_;
    std::string token_id_, active_token_, revision_;
    Json render(const Json& values, const std::string& id) const;
    std::filesystem::path secret(const std::string& id) const;
    friend Config load_config(const std::string&, Settings*);
public:
    bool editable() const { return !revision_.empty(); }
    const std::string& revision() const { return revision_; }
    void exclude_bound_account(Config& cfg, const std::string& bound);
    Json view() const;
    // Run on the file worker with a private copy. Publish only after commit.
    bool save(const Json& values, const std::string& token, const std::string& bound);
};
} // namespace ns
