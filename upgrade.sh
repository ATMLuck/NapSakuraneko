#!/usr/bin/env bash
# Stable entry point. Docker access stays on the Linux host.
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
exec python3 -I -B deploy/upgrade.py "$@"
