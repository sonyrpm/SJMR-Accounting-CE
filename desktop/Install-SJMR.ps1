# SJMR Accounting — offline installer (Windows 10/11).
# Creates a Desktop + Start menu .lnk with SJMR.ico.
# Does not use a VBS shortcut. Existing books in the profile folder are kept.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms | Out-Null

$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA "SJMRAccounting"
$ico = Join-Path $src "SJMR.ico"
$png = Join-Path $src "SJMR-icon-256.png"
$node = Join-Path $src "node.exe"

function Fail($msg) {
  [System.Windows.MessageBox]::Show($msg, "SJMR Accounting") | Out-Null
}

if (-not (Test-Path $node)) {
  Fail "Unzip the full installer first, then double-click Install.bat.`nnode.exe was not found."
  exit 1
}
if (-not (Test-Path $ico)) {
  Fail "SJMR.ico is missing from the installer folder."
  exit 1
}

function New-AppShortcut($lnkPath, $installDir) {
  $ps = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $ps1 = Join-Path $installDir "Start-SJMR.ps1"
  $icon = Join-Path $installDir "SJMR.ico"
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($lnkPath)
  $s.TargetPath = $ps
  $s.Arguments = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ps1`""
  $s.WorkingDirectory = $installDir
  $s.WindowStyle = 7
  $s.Description = "SJMR Accounting — offline books on this PC"
  if (Test-Path $icon) { $s.IconLocation = "$icon,0" }
  $s.Save()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($ws) | Out-Null
}

function Install-App {
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $pidFile = Join-Path $dest "server.pid"
  if (Test-Path $pidFile) {
    $old = ((Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1) + "").Trim()
    if ($old) { & taskkill /F /PID $old 2>$null | Out-Null }
  }
  $srcFull = (Resolve-Path $src).Path.TrimEnd("\")
  $destFull = (Resolve-Path $dest).Path.TrimEnd("\")
  if ($srcFull -ne $destFull) {
    Copy-Item -Path (Join-Path $src "*") -Destination $dest -Recurse -Force
  }
  $desktop = [Environment]::GetFolderPath("Desktop")
  $programs = Join-Path ([Environment]::GetFolderPath("StartMenu")) "Programs"
  New-Item -ItemType Directory -Force -Path $programs | Out-Null
  New-AppShortcut (Join-Path $desktop "SJMR Accounting.lnk") $dest
  New-AppShortcut (Join-Path $programs "SJMR Accounting.lnk") $dest
  try {
    netsh advfirewall firewall delete rule name="SJMR Accounting LAN" | Out-Null
  } catch { }
  $start = Join-Path $dest "Start.bat"
  if (Test-Path $start) { Start-Process -FilePath $start -WorkingDirectory $dest }
}

$win = New-Object System.Windows.Window
$win.Title = "SJMR Accounting"
$win.Width = 520
$win.Height = 420
$win.WindowStartupLocation = "CenterScreen"
$win.ResizeMode = "NoResize"
$win.Background = [System.Windows.Media.BrushConverter]::new().ConvertFrom("#0B1F33")
if (Test-Path $ico) {
  try {
    $ib = New-Object System.Windows.Media.Imaging.BitmapImage
    $ib.BeginInit()
    $ib.UriSource = [Uri]::new((Resolve-Path $ico).Path)
    $ib.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $ib.EndInit()
    $win.Icon = $ib
  } catch { }
}

$stack = New-Object System.Windows.Controls.StackPanel
$stack.Margin = [System.Windows.Thickness]::new(36, 28, 36, 28)

if (Test-Path $png) {
  $bmp = New-Object System.Windows.Media.Imaging.BitmapImage
  $bmp.BeginInit()
  $bmp.UriSource = [Uri]::new($png)
  $bmp.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
  $bmp.EndInit()
  $img = New-Object System.Windows.Controls.Image
  $img.Source = $bmp
  $img.Width = 72
  $img.Height = 72
  $img.HorizontalAlignment = "Center"
  $img.Margin = [System.Windows.Thickness]::new(0, 0, 0, 16)
  [void]$stack.Children.Add($img)
}

function Add-Text($text, $size, $weight, $color, $marginBottom) {
  $t = New-Object System.Windows.Controls.TextBlock
  $t.Text = $text
  $t.FontSize = $size
  $t.FontWeight = $weight
  $t.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFrom($color)
  $t.TextAlignment = "Center"
  $t.TextWrapping = "Wrap"
  $t.Margin = [System.Windows.Thickness]::new(0, 0, 0, $marginBottom)
  [void]$stack.Children.Add($t)
  return $t
}

Add-Text "SJMR Accounting" 22 ([System.Windows.FontWeights]::SemiBold) "#F4FFFE" 6 | Out-Null
Add-Text "Offline books on this PC  ·  no internet after install" 13 ([System.Windows.FontWeights]::Normal) "#7ED4CE" 18 | Out-Null
Add-Text "A Desktop and Start menu shortcut is created with the SJ hex icon. Your existing invoices stay on this computer." 13 ([System.Windows.FontWeights]::Normal) "#C5D0D6" 22 | Out-Null

$status = Add-Text " " 12 ([System.Windows.FontWeights]::Normal) "#D4AF5A" 14

$btn = New-Object System.Windows.Controls.Button
$btn.Content = "Install on this PC"
$btn.Height = 44
$btn.FontSize = 15
$btn.FontWeight = [System.Windows.FontWeights]::SemiBold
$btn.Cursor = "Hand"
$btn.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFrom("#0B1F33")
$btn.Background = [System.Windows.Media.BrushConverter]::new().ConvertFrom("#7ED4CE")
$btn.BorderThickness = 0
$btn.Margin = [System.Windows.Thickness]::new(40, 0, 40, 10)
$btn.Add_Click({
    $btn.IsEnabled = $false
    $btn.Content = "Installing…"
    $status.Text = "Copying program files. Books already on this PC are kept."
    [System.Windows.Forms.Application]::DoEvents()
    try {
      Install-App
      $status.Text = "Installed. Opening SJMR Accounting…"
      $btn.Content = "Installed"
      [System.Windows.Forms.Application]::DoEvents()
      $win.Close()
    } catch {
      $status.Text = $_.Exception.Message
      $btn.IsEnabled = $true
      $btn.Content = "Try again"
      Fail $_.Exception.Message
    }
  })
[void]$stack.Children.Add($btn)

$hint = Add-Text "Sign in:  admin  /  admin" 12 ([System.Windows.FontWeights]::Normal) "#8AA0AA" 0

$win.Content = $stack
[void]$win.ShowDialog()
exit 0
