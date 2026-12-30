# No IDs in Docker arguments, host files or environment variables.
param([switch]$StageD, [switch]$LoginOnly)
$ErrorActionPreference = 'Stop'
$container = if ($StageD) { 'napsakuraneko-d' } else { 'napsakuraneko-c' }
$Host.UI.RawUI.WindowTitle = "NapSakuraneko | $container targets"
function Read-TrialNumber([string]$prompt) {
    $value = Read-Host $prompt
    if ($value -notmatch '^[1-9][0-9]{0,18}$' -or ![long]::TryParse($value, [ref]([long]0))) {
        throw 'Invalid number'
    }
    return $value
}
try {
    if ($LoginOnly -and !$StageD) { throw 'Requires -StageD' }
    if ($LoginOnly) {
        Write-Host 'Login check only. Both allowlists must stay empty.'
    } elseif ($StageD) {
        Write-Host 'Both chats can reach AstrBot and SQLite. Use only the selected test commands.'
    } else {
        Write-Host 'Only /nsc in private or @this account /nsc in the group receives NS-C OK, once each.'
    }
    $config = Get-Content -Raw (Join-Path $PSScriptRoot '../config/config.example.json') | ConvertFrom-Json
    $config.account.expectedUin = Read-TrialNumber 'QQ number that will log in'
    if (!$LoginOnly) {
        $targets = @{
            privateUin = Read-TrialNumber '2/3  Private peer QQ number'
            groupUin = Read-TrialNumber '3/3  Test group number'
        }
        if ($targets.privateUin -eq $config.account.expectedUin) { throw 'Peer must be another account' }
    }
    if ($StageD) {
        $config | Add-Member -NotePropertyName access -NotePropertyValue @{
            allowAllPrivate = $false
            allowAllGroups = $false
            privateUins = @(if (!$LoginOnly) { $targets.privateUin })
            groupUins = @(if (!$LoginOnly) { $targets.groupUin })
        }
    } else {
        $config | Add-Member -NotePropertyName trial -NotePropertyValue $targets
    }
    $config.network.websocketClients[0].heartInterval = 5000
    $config | ConvertTo-Json -Depth 8 -Compress | docker exec -i $container sh -ec 'cd /run/napsakuraneko; umask 077; set -C; cat > trial.pending; napsakuraneko check-config --config /run/napsakuraneko/trial.pending; ln trial.pending config.json'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot start this trial. Check the container status.' }
} catch {
    Read-Host 'Trial setup failed. Press Enter to close' | Out-Null
    exit 1
} finally {
    $targets = $null
    $config = $null
}
