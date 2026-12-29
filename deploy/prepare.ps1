# Run from the repository root. Nothing under .temp is included in the main context.
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath 'deploy/probe.Dockerfile')) { throw 'Run from the repository root.' }
New-Item -ItemType Directory -Force -Path .temp/download | Out-Null
$package = '.temp/download/linuxqq.deb'
if (!(Test-Path -LiteralPath $package)) {
    $url = 'https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/1f13231a/QQ_3.2.36_261216_amd64_01.deb'
    $response = Invoke-RestMethod -Uri 'https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign' -Headers @{'x-oidb'='{"uint32_command":"0x9b8e","uint32_service_type":1}'; Origin='https://im.qq.com'; Referer='https://im.qq.com/linuxqq/index.shtml'} -Method Post -ContentType 'application/json' -Body (@{url=$url} | ConvertTo-Json -Compress) -TimeoutSec 25
    if (!$response.data.url.StartsWith($url+'?')) {throw "No matching QQ download URL"}
    # Pass the short-lived link via stdin to avoid exposing it on the command line.
    if ($response.data.url -match '["\r\n\\]') { throw 'Invalid download URL' }
    ('url = "' + $response.data.url + '"') | curl.exe -fsSL --config - --max-time 600 --retry 2 -o .temp/download/linuxqq.deb
    if ($LASTEXITCODE -ne 0) { throw 'Download failed. Check the official Linux QQ download page.' }
}
if ((Get-FileHash -LiteralPath $package).Hash -ne '68da7d61a0798f79e65788fb8c07497e1800954c3b7110e510a576d21312f48c') {
    throw 'Unexpected Linux QQ package. Check the version and SHA-256 before rebuilding.'
}

# Moby profiles (Apache-2.0). Extend only for Chromium user/PID/network namespaces.
$source = 'https://raw.githubusercontent.com/moby/profiles/8c7b0d245fcc96dcb12ded02e1c2a976933cda90/seccomp/default.json'
if (!(Test-Path -LiteralPath .temp/seccomp-default.json)) {
    curl.exe -fsSL --retry 2 $source -o .temp/seccomp-default.json
    if ($LASTEXITCODE -ne 0) { throw 'Cannot download Moby default profile.' }
}
if ((Get-FileHash -LiteralPath .temp/seccomp-default.json).Hash -ne '3320527d4568265ac97a077609b1bfd4cfd0d789eeb9239b7e094b1526675406') {
    throw 'Moby profile digest mismatch.'
}
$profile = Get-Content -LiteralPath .temp/seccomp-default.json -Raw | ConvertFrom-Json
foreach ($ns in @(0x10000000,0x70000000,0x20000000)) {
    $profile.syscalls += @{names=@("clone");action="SCMP_ACT_ALLOW";args=@(@{index=0;op="SCMP_CMP_MASKED_EQ";value=2114060288;valueTwo=$ns})}
}
foreach ($ns in @(0x10000000,0x40000000)) {
    $profile.syscalls += @{names=@("unshare");action="SCMP_ACT_ALLOW";args=@(@{index=0;op="SCMP_CMP_EQ";value=$ns})}
}
$profile.syscalls += @{names=@("chroot");action="SCMP_ACT_ALLOW"}
[IO.File]::WriteAllText((Join-Path $PWD '.temp/seccomp-qq.json'), ($profile | ConvertTo-Json -Depth 20 -Compress), [Text.UTF8Encoding]::new($false))
