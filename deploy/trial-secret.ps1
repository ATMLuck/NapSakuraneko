# For a fresh dedicated test instance provisioned with tests/astrbot/configure.py.
$ErrorActionPreference = 'Stop'
$base = if ($env:NS_BASE) { $env:NS_BASE } else { 'ubuntu:24.04' }
$token = docker exec astrbot python -c 'import json; p=json.load(open("data/cmd_config.json", encoding="utf-8-sig"))["platform"]; assert len(p)==1 and p[0]["id"]=="napsakuraneko_c"; print(p[0]["ws_reverse_token"])'
if ($LASTEXITCODE -ne 0 -or $token -cnotmatch '^[0-9a-f]{64}$') { throw 'Missing token' }
try {
    $token | docker run --rm -i --network none -v napsakuraneko-c-secret:/keys $base sh -ec 'umask 077; set -C; tr -d "\r\n" > /keys/onebot_token; test "$(wc -c < /keys/onebot_token)" = 64; chown 11001:11001 /keys/onebot_token; chmod 400 /keys/onebot_token'
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize a fresh secret volume' }
} finally { $token = $null }
