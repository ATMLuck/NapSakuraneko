#!/usr/bin/env bash
# Build locally. Never put a signed download URL in argv, logs or build arguments.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

die() { echo "build.sh: $*" >&2; exit 1; }
[[ $# == 0 || ( $# == 1 && $1 == --candidate ) ]] || die 'Usage: bash build.sh [--candidate]'
for tool in docker curl python3 sha256sum mktemp sed; do
    command -v "$tool" >/dev/null || die "Missing dependency: $tool"
done
docker buildx version >/dev/null || die 'Docker Buildx is required.'
docker info >/dev/null || die 'Cannot reach the Docker daemon.'

version=$(sed -nE 's/^project\(NapSakuraneko VERSION ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/p' CMakeLists.txt)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'Cannot determine the project version.'
qq_url='https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/1f13231a/QQ_3.2.36_261216_amd64_01.deb'
qq_sha256='68da7d61a0798f79e65788fb8c07497e1800954c3b7110e510a576d21312f48c'
package=$(mktemp -d "${TMPDIR:-/tmp}/napsakuraneko.XXXXXXXX")
tar_tmp=''
cleanup() {
    rm -f -- "$package/linuxqq.deb"
    rmdir -- "$package" 2>/dev/null || true
    if [[ -n $tar_tmp ]]; then
        rm -f -- "$tar_tmp"
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

echo 'Downloading Linux QQ (amd64) from Tencent...'
# The official Linux QQ page requests a short-lived link for this exact file.
curl -q -fsS --connect-timeout 10 --max-time 30 --retry 2 \
    -H 'x-oidb: {"uint32_command":"0x9b8e","uint32_service_type":1}' \
    -H 'Origin: https://im.qq.com' -e 'https://im.qq.com/linuxqq/index.shtml' \
    -H 'Content-Type: application/json' --data "{\"url\":\"$qq_url\"}" \
    'https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign' |
    python3 -I -c '
import json, sys
try:
    url = json.load(sys.stdin)["data"]["url"]
except (ValueError, KeyError, TypeError):
    sys.exit("Invalid Linux QQ download response.")
if (not isinstance(url, str) or not url.startswith(sys.argv[1] + "?")
        or not url.isascii() or not url.isprintable() or any(c in url for c in "\"\\ ")):
    sys.exit("Unexpected Linux QQ download URL.")
print(f"url = {json.dumps(url)}")
' "$qq_url" |
    curl -q -fsL --config - --proto '=https' --connect-timeout 15 --max-time 600 \
        --retry 2 --output "$package/linuxqq.deb" ||
    die 'Linux QQ download failed. Check the network and the pinned official release.'

printf '%s  %s\n' "$qq_sha256" "$package/linuxqq.deb" | sha256sum --check --status ||
    die 'Linux QQ SHA-256 mismatch. Refusing to build.'

echo "Linux QQ verified. Building NapSakuraneko $version for linux/amd64..."
revision=$(git rev-parse --verify HEAD 2>/dev/null || echo unknown)
if [[ $revision != unknown ]] && [[ -n $(git status --porcelain --untracked-files=normal) ]]; then
    revision=unknown
fi
tags=(--tag "napsakuraneko:$version" --tag napsakuraneko:quick)
if [[ ${1:-} == --candidate ]]; then
    [[ $revision =~ ^[a-f0-9]{40}$ ]] || die 'Candidates require a Git checkout.'
    tags=(--tag napsakuraneko:candidate)
fi
docker buildx build --platform linux/amd64 --load \
    --label "org.opencontainers.image.version=$version" \
    --label "org.opencontainers.image.revision=$revision" \
    --file deploy/probe.Dockerfile --target live \
    --build-context "package=$package" \
    --build-arg "BASE=${NS_BASE:-ubuntu:24.04}" \
    --build-arg "APT_MIRROR=${NS_APT_MIRROR:-}" \
    "${tags[@]}" .
echo "Local image ready: ${tags[*]}"
if [[ ${1:-} != --candidate ]]; then
    mkdir -p ./.temp
    tar_path="./.temp/napsakuraneko-${version}.tar"
    tar_tmp=$(mktemp "./.temp/napsakuraneko-${version}.tar.XXXXXXXX")
    echo "Saving image archive to $tar_path..."
    docker save --output "$tar_tmp" "napsakuraneko:$version" napsakuraneko:quick
    mv -f -- "$tar_tmp" "$tar_path"
    tar_tmp=''
    echo "Local image archive ready: $tar_path"
fi
