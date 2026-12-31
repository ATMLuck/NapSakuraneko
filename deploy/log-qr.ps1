# Windows helper for terminals that render UTF-8 half blocks with gaps.
# Read only the Docker stdout log. No admin socket, HTTP calls, login actions or files.
param([ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$')][string]$Container = 'napsakuraneko-d')

Add-Type -AssemblyName System.Drawing

function ConvertFrom-NsLogGrid([string[]]$Rows) {
    if ($Rows.Count -lt 15 -or $Rows.Count -gt 53) { return }
    $size = $Rows.Count * 2 - 1
    if (($size - 29) % 4 -ne 0) { return }
    foreach ($row in $Rows) {
        if ($row.Length -ne $size -or $row -cmatch '[^ \u2580\u2584\u2588]' -or
            !$row.StartsWith('    ') -or !$row.EndsWith('    ')) { return }
    }
    if ($Rows[0].Trim() -or $Rows[1].Trim() -or $Rows[-1].Trim() -or
        $Rows[-2].Trim() -or $Rows[-3] -cmatch '[\u2584\u2588]') { return }

    $scale = [int][Math]::Floor(450 / $size)
    $image = [Drawing.Bitmap]::new($size * $scale,$size * $scale)
    $graphics = [Drawing.Graphics]::FromImage($image)
    try {
        $graphics.Clear([Drawing.Color]::White)
        for ($i = 0; $i -lt $Rows.Count; ++$i) {
            $y = 2 * $i * $scale
            for ($j = 0; $j -lt $size; ++$j) {
                $value = [int]$Rows[$i][$j]
                if ($value -eq 0x2580 -or $value -eq 0x2588) {
                    $graphics.FillRectangle([Drawing.Brushes]::Black,$j*$scale,$y,$scale,$scale)
                }
                if ($value -eq 0x2584 -or $value -eq 0x2588) {
                    $graphics.FillRectangle([Drawing.Brushes]::Black,$j*$scale,$y+$scale,$scale,$scale)
                }
            }
        }
        return $image
    } catch {
        $image.Dispose()
        throw
    } finally { $graphics.Dispose() }
}

function Read-NsLogLine([hashtable]$State, [string]$Line) {
    if ($Line -cmatch '^\[NapSakuraneko\] WebUI (https?://[^ /?#@]+/)(?: |$)') {
        $State.Address = $Matches[1]
    } elseif ($Line -cmatch '^\[NapSakuraneko\] QR-BEGIN ([0-9]{1,12}) ') {
        $State.Start = $Matches[1]
        $State.Rows = @()
        $State.Action = 'clear'
    } elseif ($Line -cmatch '^\[NapSakuraneko\] QR-END ([0-9]{1,12}) ') {
        $State.Action = 'clear'
        if ($State.Start -ceq $Matches[1]) {
            $State.Image = ConvertFrom-NsLogGrid $State.Rows
            if ($State.Image) { $State.Action = 'show' }
        }
        $State.Start = ''
        $State.Rows = @()
    } elseif ($Line -cmatch '^\[NapSakuraneko\] (QR-EXPIRED|QR-HIDDEN|QQ-ONLINE) ') {
        $State.Action = $Matches[1]
        $State.Start = ''
        $State.Rows = @()
    } elseif ($State.Start) {
        if ($State.Rows.Count -lt 53 -and $Line -cmatch '^[ \u2580\u2584\u2588]{29,105}$') {
            $State.Rows += $Line
        } else {
            $State.Start = ''
            $State.Rows = @()
        }
    }
}

# Dot-sourcing loads the two pure helpers for offline tests only.
if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$started = docker inspect --format '{{.State.StartedAt}}' $Container
if ($LASTEXITCODE -or $started -notmatch '^[0-9T:.Z-]+$') { throw 'Container unavailable' }

$process = [Diagnostics.Process]::new()
$process.StartInfo.FileName = (Get-Command docker.exe -CommandType Application).Source
$process.StartInfo.Arguments = "logs --follow --since $started $Container"
$process.StartInfo.UseShellExecute = $false
$process.StartInfo.CreateNoWindow = $true
$process.StartInfo.RedirectStandardOutput = $true
$process.StartInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false,$true)
$window = [Windows.Forms.Form]::new()
$window.Text = 'NapSakuraneko | Docker log QR'
$window.StartPosition = 'CenterScreen'
$window.FormBorderStyle = 'FixedDialog'
$window.MaximizeBox = $false
$window.ClientSize = [Drawing.Size]::new(486,548)
$window.BackColor = [Drawing.Color]::White
$picture = [Windows.Forms.PictureBox]::new()
$picture.SetBounds(18,46,450,450)
$picture.SizeMode = 'CenterImage'
$address = [Windows.Forms.Label]::new()
$address.SetBounds(8,6,470,36)
$address.TextAlign = 'MiddleCenter'
$notice = [Windows.Forms.Label]::new()
$notice.SetBounds(8,500,470,40)
$notice.TextAlign = 'MiddleCenter'
$notice.Text = 'Waiting for QR in the Docker log ...'
$window.Controls.AddRange(@($address,$notice,$picture))
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 100
$state = @{Start='';Rows=@();Address='';Action=''}
$until = [DateTime]::UtcNow.AddMinutes(5)
$timer.Add_Tick({
    try {
        if ([DateTime]::UtcNow -ge $until -or $process.HasExited) { $window.Close(); return }
        for ($count=0; $count -lt 128 -and $state.Read.IsCompleted; ++$count) {
            $line = $state.Read.GetAwaiter().GetResult()
            if ($null -eq $line) { $window.Close(); return }
            $state.Read = $process.StandardOutput.ReadLineAsync()
            Read-NsLogLine $state $line
            $address.Text = 'WebUI  ' + $state.Address
            if (!$state.Action) { continue }
            $old = $picture.Image
            $picture.Image = $null
            if ($old) { $old.Dispose() }
            switch ($state.Action) {
                'show' {
                    $picture.Image = $state.Image
                    $state.Image = $null
                    $notice.Text = 'Scan with QQ and confirm on your phone. Do not share.'
                }
                'QR-EXPIRED' { $notice.Text = 'Expired. Refresh in the WebUI.' }
                'QR-HIDDEN' { $notice.Text = 'Login screen changed. Check your phone.' }
                'QQ-ONLINE' { $window.Close(); return }
                default { $notice.Text = 'Waiting for a complete log block ...' }
            }
            $state.Action = ''
        }
    } catch { $window.Close() }
})
$window.Add_Shown({ $window.Activate(); $timer.Start() })
try {
    [void]$process.Start()
    $state.Read = $process.StandardOutput.ReadLineAsync()
    [Windows.Forms.Application]::Run($window)
} finally {
    $timer.Dispose()
    if ($picture.Image) { $picture.Image.Dispose() }
    $window.Dispose()
    if (!$process.HasExited) { $process.Kill() }
    $process.Dispose()
}
