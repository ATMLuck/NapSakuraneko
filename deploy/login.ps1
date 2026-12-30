# The only image source is the QR element of the in-container Linux QQ login window.
param([switch]$StageC, [switch]$StageD)
$container = if ($StageD) { 'napsakuraneko-d' } elseif ($StageC) { 'napsakuraneko-c' } else { 'napsakuraneko-a' }
$program = if ($StageC -or $StageD) { 'napsakuraneko' } else { 'qq-probe' }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = [Windows.Forms.Form]::new()
$form.Text = 'NapSakuraneko | Linux QQ'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = [Drawing.Size]::new(410,460)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$view = [Windows.Forms.PictureBox]::new()
$view.Size = [Drawing.Size]::new(378,378)
$view.Location = [Drawing.Point]::new(16,16)
$view.BackColor = [Drawing.Color]::White
$view.SizeMode = 'Zoom'
$label = [Windows.Forms.Label]::new()
$label.SetBounds(6,398,398,55)
$label.TextAlign = 'MiddleCenter'
$label.Text = 'Waiting for Linux QQ ...'
$form.Controls.AddRange(@($label,$view))
$button = [Windows.Forms.Button]::new()
$button.SetBounds(58,181,294,54)
$button.Text = 'Log in with the saved QQ account'
$button.Visible = $false
$form.Controls.Add($button)
$button.BringToFront()
$button.Add_Click({
    $button.Enabled = $false
    if ($button.Tag -eq 'refresh-login') { $label.Text = 'Requesting a fresh code ...' }
    else { $label.Text = 'Confirm on your phone if prompted.' }
    docker exec $container $program $button.Tag | Out-Null
    if ($LASTEXITCODE -ne 0) { $button.Enabled = $true }
})
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 3500
$until = [DateTime]::UtcNow.AddMinutes(5)
function Clear-ProbePicture {
    $old = $view.Image
    $view.Image = $null
    if ($old) { $old.Dispose() }
}
function Update-ProbePicture {
    $timer.Stop()
    try {
        if ([DateTime]::UtcNow -gt $until) { $form.Close(); return }
        $status = docker exec $container $program status | ConvertFrom-Json
        if (!$status.bridge) { throw 'Offline' }
        if ($status.state -eq 'online') { $form.Close(); return }
        $button.Visible = $status.detail -eq 'quick_login' -or $status.canRefresh
        if ($button.Visible) {
            Clear-ProbePicture
            $action = if ($status.canRefresh) { 'refresh-login' } else { 'continue-login' }
            if ($button.Tag -ne $action) { $button.Enabled = $true }
            $button.Tag = $action
            if ($status.canRefresh) {
                $button.Text = 'Refresh QR code'
                if ($button.Enabled) { $label.Text = 'The QR code has expired.' }
            } else {
                $button.Text = 'Log in with the saved QQ account'
                if ($button.Enabled) { $label.Text = 'Linux QQ found one account in this profile.' }
            }
            return
        }
        $button.Enabled = $true
        if (!$status.qrReady) {
            Clear-ProbePicture
            $label.Text = 'Linux QQ  /  ' + $status.detail
            return
        }
        $viewerArgs = if ($StageC -or $StageD) { @('login','--viewer') } else { @('login') }
        $reply = docker exec $container $program @viewerArgs | ConvertFrom-Json
        if (!$reply.png) { throw 'QR not ready' }
        $stream = [IO.MemoryStream]::new([Convert]::FromBase64String($reply.png))
        try {
            $image = [Drawing.Image]::FromStream($stream)
            try {
                Clear-ProbePicture
                $view.Image = [Drawing.Bitmap]::new($image)
            } finally { $image.Dispose() }
        } finally { $stream.Dispose() }
        $label.Text = 'Scan with QQ and confirm on your phone.'
    } catch {
        $button.Visible = $false
        Clear-ProbePicture
        $label.Text = 'Waiting for Linux QQ ...'
    } finally {
        if ($form.Visible) { $timer.Start() }
    }
}
$timer.Add_Tick({ Update-ProbePicture })
$form.Add_Shown({
    $form.TopMost = $true
    $form.Activate()
    $form.TopMost = $false
    Update-ProbePicture
    if ($form.Visible -and $view.Image) { Write-Host 'Local QR viewer ready.' }
})
try { [Windows.Forms.Application]::Run($form) }
finally { $timer.Dispose(); Clear-ProbePicture; $form.Dispose() }
