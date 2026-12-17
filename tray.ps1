param([string]$OpenFile = "")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Win32PhotoAI {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
# Kurulumun indirdiği çalışma zamanları (runtime\node, runtime\ffmpeg) sistemdekilerden önce gelsin
foreach ($rt in @((Join-Path $Root 'runtime\ffmpeg\bin'), (Join-Path $Root 'runtime\node'))) {
    if (Test-Path $rt) { $env:Path = "$rt;$env:Path" }
}
$NodeExe = Join-Path $Root 'runtime\node\node.exe'
if (-not (Test-Path $NodeExe)) { $NodeExe = 'node' }
$Url = "http://127.0.0.1:8787"
$OutputDir = Join-Path ([Environment]::GetFolderPath("MyPictures")) "PhotoAI"
$DataDir = Join-Path $Root "server\data"
$ShutdownFlag = Join-Path $DataDir ".shutdown"
$ClosePromptFlag = Join-Path $DataDir ".close_prompt"

function Maximize-PhotoAIWindow {
    for ($i = 0; $i -lt 35; $i++) {
        Start-Sleep -Milliseconds 150
        try {
            $procs = Get-Process -Name chrome, msedge -ErrorAction SilentlyContinue | Where-Object {
                $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*Photo AI*"
            }
            if ($procs) {
                foreach ($p in $procs) {
                    [Win32PhotoAI]::ShowWindow($p.MainWindowHandle, 3) | Out-Null
                    [Win32PhotoAI]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
                }
                return
            }
        } catch {}
    }
}

function Open-PhotoAIWindow {
    $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LocalAppData\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($chrome) {
        Start-Process -FilePath $chrome -ArgumentList "--app=$Url --start-maximized" -WindowStyle Maximized
    } elseif ($edge) {
        Start-Process -FilePath $edge -ArgumentList "--app=$Url --start-maximized" -WindowStyle Maximized
    } else {
        Start-Process $Url -WindowStyle Maximized
    }
    Maximize-PhotoAIWindow
}

function Stop-PhotoAIServers {
    foreach ($port in @(8789, 8788, 8787)) {
        try {
            $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
            foreach ($c in $conns) {
                if ($c.OwningProcess -gt 4) {
                    Start-Process -FilePath "taskkill.exe" -ArgumentList "/PID $($c.OwningProcess) /F /T" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
                }
            }
        } catch {}
    }
}

# Çift tıklanan .pai projesini çalışan uygulamaya ilet. Açık bir pencere varsa true döner.
function Send-PendingProject {
    if (-not $OpenFile) { return $false }
    try {
        $full = [System.IO.Path]::GetFullPath($OpenFile)
        $body = @{ path = $full } | ConvertTo-Json -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
        $r = Invoke-RestMethod -Uri "$Url/api/project/pending" -Method Post -Body $bytes -ContentType "application/json; charset=utf-8" -TimeoutSec 3
        return [bool]$r.hasWindow
    } catch { return $false }
}

# Zaten çalışıyorsa: projeyi ilet; pencere açıksa öne getir, değilse pencere aç
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\PhotoAI_Tray_Singleton", [ref]$createdNew)
if (-not $createdNew) {
    $hasWindow = Send-PendingProject
    if ($hasWindow) { Maximize-PhotoAIWindow } else { Open-PhotoAIWindow }
    [System.Environment]::Exit(0)
}

# Eski bayrakları temizle
Remove-Item -Path $ShutdownFlag -Force -ErrorAction SilentlyContinue
Remove-Item -Path $ClosePromptFlag -Force -ErrorAction SilentlyContinue

# Koyu temalı ortalanmış kapatma onay penceresi
function Show-ShutdownConfirmDialog {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = "Photo AI — Kapatma Onayı"
    $form.Size = New-Object System.Drawing.Size(440, 210)
    $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
    $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.BackColor = [System.Drawing.Color]::FromArgb(24, 24, 30)
    $form.ForeColor = [System.Drawing.Color]::FromArgb(232, 232, 238)
    $form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)

    $lblTitle = New-Object System.Windows.Forms.Label
    $lblTitle.Text = "Tüm GPU motoru ve sunucular kapatılsın mı?"
    $lblTitle.Font = New-Object System.Drawing.Font("Segoe UI", 11, [System.Drawing.FontStyle]::Bold)
    $lblTitle.Location = New-Object System.Drawing.Point(22, 18)
    $lblTitle.Size = New-Object System.Drawing.Size(390, 26)
    $form.Controls.Add($lblTitle)

    $lblMsg = New-Object System.Windows.Forms.Label
    $lblMsg.Text = "Photo AI penceresini kapattınız. Arka plandaki yerel ekran kartı motorları ve sunucu portları (8787 / 8788 / 8789) da anında kapatılsın mı? Çalışmalarınız otomatik olarak hafızada saklandı."
    $lblMsg.ForeColor = [System.Drawing.Color]::FromArgb(165, 164, 178)
    $lblMsg.Location = New-Object System.Drawing.Point(22, 50)
    $lblMsg.Size = New-Object System.Drawing.Size(390, 62)
    $form.Controls.Add($lblMsg)

    $btnKeep = New-Object System.Windows.Forms.Button
    $btnKeep.Text = "Arka planda kalsın"
    $btnKeep.Location = New-Object System.Drawing.Point(22, 126)
    $btnKeep.Size = New-Object System.Drawing.Size(148, 34)
    $btnKeep.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
    $btnKeep.BackColor = [System.Drawing.Color]::FromArgb(38, 38, 46)
    $btnKeep.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(62, 62, 74)
    $btnKeep.ForeColor = [System.Drawing.Color]::White
    $btnKeep.DialogResult = [System.Windows.Forms.DialogResult]::No
    $form.Controls.Add($btnKeep)

    $btnQuit = New-Object System.Windows.Forms.Button
    $btnQuit.Text = "Evet, hepsini kapat"
    $btnQuit.Location = New-Object System.Drawing.Point(184, 126)
    $btnQuit.Size = New-Object System.Drawing.Size(228, 34)
    $btnQuit.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
    $btnQuit.BackColor = [System.Drawing.Color]::FromArgb(214, 72, 92)
    $btnQuit.FlatAppearance.BorderSize = 0
    $btnQuit.ForeColor = [System.Drawing.Color]::White
    $btnQuit.DialogResult = [System.Windows.Forms.DialogResult]::Yes
    $form.Controls.Add($btnQuit)

    $form.AcceptButton = $btnQuit
    $form.CancelButton = $btnKeep
    $res = $form.ShowDialog()
    $form.Dispose()
    return ($res -eq [System.Windows.Forms.DialogResult]::Yes)
}

# Özel Photo AI sistem tepsisi ikonu
$bmp = New-Object System.Drawing.Bitmap(32, 32)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 0)),
    (New-Object System.Drawing.Point(32, 32)),
    [System.Drawing.Color]::FromArgb(139, 124, 255),
    [System.Drawing.Color]::FromArgb(255, 207, 107)
)
$g.FillEllipse($brush, 2, 2, 28, 28)
$inner = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(24, 24, 30))
$g.FillEllipse($inner, 9, 9, 14, 14)
$dot = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
$g.FillEllipse($dot, 13, 13, 6, 6)
$g.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = $icon
$notify.Text = "Photo AI — Arka Plan Sunucusu & Yerel GPU"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $menu.Items.Add("Photo AI Penceresini Aç")
$miFolder = $menu.Items.Add("Kayıt Klasörünü Aç (Resimler\PhotoAI)")
$menu.Items.Add("-") | Out-Null
$miQuit = $menu.Items.Add("Kapat (Sunucu + GPU Motoru)")
$notify.ContextMenuStrip = $menu

$script:nodeProc = $null
function Ensure-ServerRunning {
    try {
        Invoke-WebRequest -Uri "$Url/api/config" -UseBasicParsing -TimeoutSec 1 | Out-Null
        return $true
    } catch {}

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $NodeExe
    $psi.Arguments = "`"$Root\server\index.mjs`""
    $psi.WorkingDirectory = $Root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $script:nodeProc = [System.Diagnostics.Process]::Start($psi)

    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 250
        try {
            Invoke-WebRequest -Uri "$Url/api/config" -UseBasicParsing -TimeoutSec 1 | Out-Null
            return $true
        } catch {}
    }
    return $false
}

$script:quitting = $false
function Quit-All {
    if ($script:quitting) { return }
    $script:quitting = $true
    try { $script:pollTimer.Stop() } catch {}
    # Önce tepsi simgesini ANINDA gizleyip yok et (hayalet simge kalmasın!)
    try { $notify.Visible = $false; $notify.Dispose() } catch {}
    Remove-Item -Path $ShutdownFlag -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $ClosePromptFlag -Force -ErrorAction SilentlyContinue
    # Tüm GPU motorlarını (8788, 8789) ve Node sunucusunu (8787) ağaç olarak anında sonlandır
    Stop-PhotoAIServers
    if ($script:nodeProc -and -not $script:nodeProc.HasExited) {
        try { Start-Process -FilePath "taskkill.exe" -ArgumentList "/PID $($script:nodeProc.Id) /F /T" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue } catch {}
    }
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
    [System.Windows.Forms.Application]::Exit()
    [System.Environment]::Exit(0)
}

$miOpen.Add_Click({
    Ensure-ServerRunning | Out-Null
    Open-PhotoAIWindow
})

$miFolder.Add_Click({
    if (-not (Test-Path $OutputDir)) { New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null }
    Start-Process "explorer.exe" $OutputDir
})

$miQuit.Add_Click({ Quit-All })

$notify.Add_DoubleClick({
    Ensure-ServerRunning | Out-Null
    Open-PhotoAIWindow
})

# Donmasız dosya bayrağı denetimi (HTTP bloklaması YOK -> tepsi asla donmaz!)
$script:dialogOpen = $false
$script:pollTimer = New-Object System.Windows.Forms.Timer
$script:pollTimer.Interval = 300
$script:pollTimer.Add_Tick({
    if ($script:quitting -or $script:dialogOpen) { return }
    if (Test-Path $ShutdownFlag) {
        Quit-All
        return
    }
    if ($script:nodeProc -and $script:nodeProc.HasExited) {
        Quit-All
        return
    }
    if (Test-Path $ClosePromptFlag) {
        Remove-Item -Path $ClosePromptFlag -Force -ErrorAction SilentlyContinue
        $script:dialogOpen = $true
        $shouldQuit = Show-ShutdownConfirmDialog
        $script:dialogOpen = $false
        if ($shouldQuit) { Quit-All }
    }
})

if (Ensure-ServerRunning) {
    $hasWindow = Send-PendingProject
    if ($hasWindow) { Maximize-PhotoAIWindow } else { Open-PhotoAIWindow }
    $script:pollTimer.Start()
    [System.Windows.Forms.Application]::Run()
} else {
    try { $notify.Visible = $false } catch {}
    $mm = Join-Path $Root 'ModelManager\ModelManager.exe'
    $msg = "Photo AI sunucusu başlatılamadı.`n`nNode.js çalışma zamanı ya da uygulama dosyaları eksik olabilir. 'PhotoAI Model Yöneticisi' > Sağlık sekmesi sorunu bulup düzeltebilir.`n`nŞimdi açılsın mı?"
    $r = [System.Windows.Forms.MessageBox]::Show($msg, 'Photo AI', 'YesNo', 'Warning')
    if ($r -eq 'Yes' -and (Test-Path $mm)) { Start-Process -FilePath $mm -ArgumentList '--tab', 'health' }
    Quit-All
}
