"""Run inside a fresh, dedicated AstrBot test container from /AstrBot."""
import json
import os
from pathlib import Path
import secrets

os.umask(0o077)
path = Path("data/cmd_config.json")
original = path.read_bytes()
cfg = json.loads(original.decode("utf-8-sig"))
if cfg["platform"] or cfg["provider"] or cfg["provider_sources"]:
    raise SystemExit("Use a dedicated instance with no platforms or providers.")
if set(Path("data/plugins").iterdir()) != {Path("data/plugins/astrbot_plugin_nsc")}:
    raise SystemExit("Expected only the integration plugin.")
if "/" not in cfg["wake_prefix"] or cfg["platform_settings"]["id_whitelist"]:
    raise SystemExit("Expected default command prefix and empty whitelist.")
cfg["platform"].append({
    "id": "napsakuraneko_c", "type": "aiocqhttp", "enable": True,
    "ws_reverse_host": "0.0.0.0", "ws_reverse_port": 6199,
    "ws_reverse_token": secrets.token_hex(32),
})
cfg["provider_settings"]["enable"] = False
cfg.update(disable_metrics=True, log_level="ERROR", log_file_enable=False, trace_enable=False)
cfg["platform_settings"].update(
    ignore_bot_self_message=True, reply_with_mention=False, reply_with_quote=False,
)
with path.with_suffix(".before-nsc.json").open("xb") as backup:
    backup.write(original)
temp = path.with_suffix(".nsc.tmp")
with temp.open("x", encoding="utf-8-sig") as f:
    json.dump(cfg, f, indent=2, ensure_ascii=False)
temp.replace(path)
