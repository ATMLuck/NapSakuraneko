# Account and target values stay in this terminal process and the private IPC channel.
$ErrorActionPreference = 'Stop'
$status = docker exec napsakuraneko-a qq-probe status | ConvertFrom-Json
if (!$status.receive -or $status.identity -ne 'unbound') { throw 'Probe is not ready for binding.' }
try {
    $binding = [ordered]@{
        expectedUin = Read-Host '1/3  Logged-in QQ number'
        privateUin = Read-Host '2/3  Private peer QQ number'
        groupUin = Read-Host '3/3  Test group number'
    }
    foreach ($value in $binding.Values) {
        if ($value -notmatch '^[1-9][0-9]{0,18}$') { throw 'Invalid number.' }
    }
    $binding | ConvertTo-Json -Compress | docker exec -i napsakuraneko-a qq-probe bind
    if ($LASTEXITCODE -ne 0) { throw 'Binding failed. Check status and account.' }
} finally { $binding = $null }
