#!/usr/bin/env bash
# Default is entirely offline. For a full migration drill supply two local fixture images.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
for file in build.sh upgrade.sh tests/upgrade.sh; do bash -n "$file"; done
python3 -I -B tests/upgrade.py "$@"
