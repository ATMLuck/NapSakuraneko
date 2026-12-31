# Windows PowerShell 5.1 or PowerShell 7 on Windows. Uses no container or account.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../deploy/log-qr.ps1')
$state = @{}
Read-NsLogLine $state '[NapSakuraneko] WebUI http://127.0.0.1:6960/ (local)'
Read-NsLogLine $state '[NapSakuraneko] WebUI setup code: synthetic'
if ($state.Address -cne 'http://127.0.0.1:6960/') { throw 'Address parsing' }
$random = [Random]::new(101)
foreach ($size in 45,49) {
    $scale = [int][Math]::Floor(450/$size)
    $expected = [bool[,]]::new($size,($size+1))
    $rows = @()
    for ($y=0; $y -lt $size; $y+=2) {
        $line = ''
        for ($x=0; $x -lt $size; ++$x) {
            $bits = 0
            for ($k=0; $k -lt 2; ++$k) {
                if ($x -ge 4 -and $x -lt $size-4 -and ($y+$k) -ge 4 -and
                    ($y+$k) -lt $size-4 -and $random.Next(2)) {
                    $expected[$x,($y+$k)] = $true
                    $bits += 1 -shl $k
                }
            }
            $line += [char]@(32,0x2580,0x2584,0x2588)[$bits]
        }
        $rows += $line
    }
    $header = '[NapSakuraneko] QR-BEGIN 100 start'
    $footer = '[NapSakuraneko] QR-END 100 end'
    Read-NsLogLine $state $header
    foreach ($line in $rows) { Read-NsLogLine $state $line }
    Read-NsLogLine $state $footer
    if ($state.Action -ne 'show' -or !$state.Image) { throw 'Missing image' }
    try {
        for ($x=0; $x -lt $size; ++$x) {
            for ($y=0; $y -lt $size; ++$y) {
                $pixel = $state.Image.GetPixel($x*$scale,$y*$scale)
                if (($pixel.R -eq 0) -ne $expected[$x,$y]) { throw 'Pixel mismatch' }
            }
        }
    } finally { $state.Image.Dispose(); $state.Image = $null }
    foreach ($damage in 'missing','cropped','bad','stale','interleaved') {
        Read-NsLogLine $state $header
        for ($i=0; $i -lt $rows.Count; ++$i) {
            $line = $rows[$i]
            if ($i -eq 10) {
                if ($damage -eq 'missing') { continue }
                if ($damage -eq 'cropped') { $line = $line.Substring(1) }
                if ($damage -eq 'bad') { $line = 'invalid' }
                if ($damage -eq 'interleaved') { Read-NsLogLine $state '[NapSakuraneko] QR-HIDDEN screen' }
            }
            Read-NsLogLine $state $line
        }
        if ($damage -eq 'stale') { Read-NsLogLine $state ($footer.Replace('100','101')) }
        else { Read-NsLogLine $state $footer }
        if ($state.Image -or $state.Action -eq 'show') { throw "Accepted $damage block" }
    }
    Write-Host "$size x $size cells and damaged blocks OK"
}
foreach ($status in 'QR-EXPIRED','QR-HIDDEN','QQ-ONLINE') {
    Read-NsLogLine $state "[NapSakuraneko] $status test"
    if ($state.Action -ne $status) {throw 'Status parsing'}
}
