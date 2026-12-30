$ErrorActionPreference = "Continue"
$app = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $app

$node = Join-Path $app "node.exe"
$runJs = Join-Path $app "run.mjs"
$pidFile = Join-Path $app "server.pid"
$readyFile = Join-Path $app "server.ready"
$electron = Join-Path $app "app-window\sjmracc.exe"
if (-not (Test-Path $electron)) { $electron = Join-Path $app "app-window\electron.exe" }

function Show-Err($msg) {
  Add-Type -AssemblyName PresentationFramework | Out-Null
  [System.Windows.MessageBox]::Show($msg, "SJMR Accounting") | Out-Null
}

$roleFile = Join-Path $app "installation-role.json"
$role = ""
if (Test-Path $roleFile) {
  $raw = ""
  try { $raw = Get-Content $roleFile -Raw -ErrorAction Stop } catch { $raw = "" }
  if ($raw -match '"role"\s*:\s*"client"') { $role = "client" }
  elseif ($raw -match '"role"\s*:\s*"server"') { $role = "server" }
  else {
    Show-Err "The installation role file is damaged. Repair this installation. Books were not started."
    exit 1
  }
}

if ($role -eq "client") {
  if (-not (Test-Path $electron)) {
    Show-Err "The Office window is missing. Run SJMR-Accounting-Setup.exe again and choose Client. This PC will not start its own books."
    exit 1
  }
  Start-Process -FilePath $electron -ArgumentList "--client" -WorkingDirectory $app
  exit 0
}

if (-not (Test-Path $node)) {
  Show-Err "node.exe is missing. Run SJMR-Accounting-Setup.exe again."
  exit 1
}
if (-not (Test-Path $runJs)) {
  Show-Err "run.mjs is missing. Run SJMR-Accounting-Setup.exe again."
  exit 1
}

# Native desktop window owns the books. Closing the window saves invoices then stops the books
# so other office PCs cannot keep posting after you have exited.
if (Test-Path $electron) {
  Start-Process -FilePath $electron -WorkingDirectory $app
  exit 0
}

if (Test-Path $pidFile) {
  $old = ((Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1) + "").Trim()
  if ($old) {
    $alive = Get-Process -Id $old -ErrorAction SilentlyContinue
    if (-not $alive) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }
  }
}

$needStart = $true
if (Test-Path $pidFile) {
  $old = ((Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1) + "").Trim()
  if ($old -and (Get-Process -Id $old -ErrorAction SilentlyContinue)) { $needStart = $false }
}

if ($needStart) {
  Remove-Item $readyFile -Force -ErrorAction SilentlyContinue
  Start-Process -FilePath $node -ArgumentList "`"$runJs`"" -WorkingDirectory $app -WindowStyle Hidden | Out-Null
}

$port = ""
for ($i = 0; $i -lt 80; $i++) {
  if (Test-Path $readyFile) {
    $port = ((Get-Content $readyFile -Raw -ErrorAction SilentlyContinue) + "").Trim()
    if ($port) { break }
  }
  Start-Sleep -Milliseconds 250
}
if (-not $port) {
  Show-Err "SJMR Accounting could not start. Run SJMR-Accounting-Setup.exe again."
  exit 1
}

$profileDir = Join-Path $app "profile"
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
$url = "http://127.0.0.1:$port/"

$edgeCandidates = @(
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$chromeCandidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
)
$edge = $edgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
$chrome = $chromeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($edge) {
  Start-Process -FilePath $edge -ArgumentList @("--app=$url", "--user-data-dir=$profileDir")
} elseif ($chrome) {
  Start-Process -FilePath $chrome -ArgumentList @("--app=$url", "--user-data-dir=$profileDir")
} else {
  Start-Process $url
}
exit 0
