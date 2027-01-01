# Prepare only the Linux QQ package. Both deployments use deploy/seccomp-qq.json.
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath 'deploy/probe.Dockerfile')) { throw 'Run from the repository root.' }
if (!(Test-Path -LiteralPath 'deploy/seccomp-qq.json' -PathType Leaf)) { throw 'Missing bundled QQ seccomp profile.' }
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
