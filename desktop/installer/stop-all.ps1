# Installer-only: stop EVERY SJMR process before program files are replaced (Owner, 2026-10-31). Windows PowerShell 5.1. ASCII only.
# Stop:   SJMR VPN service SJMRWinNet (start type set to Disabled while setup runs so Windows recovery cannot restart it), native
#         PostgreSQL started from <install>\pgsql (pg_ctl stop -m fast), then every process whose program or a loaded module is inside
#         the install folder(s) (app window, books server node.exe, VPN tools/tray, children). Stop-Process, then taskkill /F /T.
#         Then the program files must be renameable (lock check, retry loop). Exit 0 = all stopped, 3 = something could not be stopped
#         (its name, PID and path are written to -BlockedFile for the setup message). Never touches books, data or VPN settings.
# Finish: restores the service start type and starts the VPN and database again if they were running before.
# A missing service or one that cannot reach Running is a failure, never marked finished.
param(
  [Parameter(Mandatory = $true)][ValidateSet('Stop', 'Finish')][string]$Action,
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$StateFile,
  [string]$AlsoDir = '',
  [int]$SkipProcessId = 0,
  [string]$SetupPath = '',
  [switch]$EnsurePostgresRunning,
  [string]$BlockedFile = '',
  [string]$LockList = '',
  [int]$ServiceTimeoutSec = 60,
  [int]$KillTimeoutSec = 15,
  [int]$LockTimeoutSec = 30
)
$ErrorActionPreference = 'Continue'
$ServiceName = 'SJMRWinNet'
$Utf8 = New-Object Text.UTF8Encoding($false)
$Never = @('system', 'idle', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'explorer', 'dwm', 'fontdrvhost', 'sihost', 'msmpeng', 'searchindexer', 'searchprotocolhost', 'searchfilterhost', 'runtimebroker')
function Say([string]$t) { Write-Host ('[' + (Get-Date -Format 'HH:mm:ss') + '] ' + $t) }
function Norm([string]$p) { if (-not $p) { return '' }; return $p.TrimEnd('\') }
$Roots = @((Norm $InstallDir), (Norm $AlsoDir)) | Where-Object { $_ } | Select-Object -Unique
function Inside([string]$path) {
  if (-not $path) { return $false }
  foreach ($r in $Roots) { if ($path.Equals($r, [StringComparison]::OrdinalIgnoreCase) -or $path.StartsWith($r + '\', [StringComparison]::OrdinalIgnoreCase)) { return $true } }
  return $false
}
function Save-State($s) { try { [IO.File]::WriteAllText($StateFile, ($s | ConvertTo-Json -Depth 4), $Utf8) }
  catch { Write-Blocked ('Could not save installer service recovery state: ' + $_.Exception.Message); exit 6 } }
function Read-State { if (Test-Path -LiteralPath $StateFile) { return (Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json) }; return $null }
function Run-Sc([string[]]$a) { $o = & sc.exe @a 2>&1; return (($o | Out-String).Trim()) }
function Service-Info {
  $w = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
  if (-not $w) { return $null }
  return [pscustomobject]@{ State = [string]$w.State; StartMode = [string]$w.StartMode; ProcessId = [int]$w.ProcessId; Path = [string]$w.PathName }
}
function Sc-StartType([string]$mode) { switch ($mode) { 'Auto' { 'auto' } 'Manual' { 'demand' } 'Disabled' { 'disabled' } 'Boot' { 'boot' } 'System' { 'system' } default { 'demand' } } }

function Our-Processes {
  $self = $PID
  $list = @()
  $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $byId = @{}
  foreach ($entry in $processes) { $byId[[int]$entry.ProcessId] = $entry }
  # Older launchers run the NSIS bootstrap inside updates. Never taskkill /T
  # that setup ancestor: it would also terminate the protected child installer.
  # Only verified ancestors with SJMR setup paths qualify; the old app still stops.
  $bootstrapIds = @{}
  $visited = @{}
  $ancestor = $byId[$SkipProcessId]
  while ($SkipProcessId -gt 4 -and $ancestor -and [int]$ancestor.ParentProcessId -gt 4) {
    $parentId = [int]$ancestor.ParentProcessId
    if ($visited.ContainsKey($parentId)) { break }
    $visited[$parentId] = $true
    $ancestor = $byId[$parentId]
    if (-not $ancestor) { break }
    if ([string]$ancestor.ExecutablePath -match '(?i)(?:^|\\)SJMR-Accounting-(?:Setup-[A-Za-z0-9._-]+|Updater)\.exe$') { $bootstrapIds[$parentId] = $true }
  }
  $script:SetupAncestorIds = $visited
  foreach ($p in $processes) {
    if ($p.ProcessId -eq $self -or $p.ProcessId -le 4) { continue }
    if ($SkipProcessId -gt 4 -and $p.ProcessId -eq $SkipProcessId) { continue }
    if ($bootstrapIds.ContainsKey([int]$p.ProcessId)) { continue }
    $hit = Inside ([string]$p.ExecutablePath)
    if (-not $hit) {
      # a process outside the folder that has one of our DLLs (wintun.dll, node addons) loaded also keeps the files locked
      try { $gp = Get-Process -Id $p.ProcessId -ErrorAction Stop; foreach ($m in @($gp.Modules)) { if (Inside $m.FileName) { $hit = $true; break } } } catch { }
    }
    if ($hit) { $list += $p }
  }
  return $list
}

function Stop-Service-Safely($state) {
  $i = Service-Info
  if (-not $i) { Say 'SJMR VPN service: not installed'; return $true }
  Say ("SJMR VPN service: {0}, start type {1}, PID {2}" -f $i.State, $i.StartMode, $i.ProcessId)
  if (-not $state.serviceSeen) { $state.serviceSeen = $true; $state.wasRunning = ($i.State -ne 'Stopped'); $state.startMode = $i.StartMode; Save-State $state }
  if ($i.State -eq 'Stopped') { return $true }
  # Disabled while setup runs: the service is set to restart on failure, and Windows would start it again after a kill.
  if ($i.StartMode -ne 'Disabled') { Say ('sc config start= disabled: ' + (Run-Sc @('config', $ServiceName, 'start=', 'disabled'))) }
  Say ('sc stop: ' + (Run-Sc @('stop', $ServiceName)))
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $ServiceTimeoutSec) {
    $i = Service-Info; if (-not $i -or $i.State -eq 'Stopped') { Say ("SJMR VPN service stopped after {0:N0} s" -f $sw.Elapsed.TotalSeconds); return $true }
    Start-Sleep -Milliseconds 500
  }
  $i = Service-Info
  Say ("SJMR VPN service still {0} after {1} s: killing PID {2}" -f $i.State, $ServiceTimeoutSec, $i.ProcessId)
  if ($i.ProcessId -gt 4) { & taskkill.exe /PID $i.ProcessId /T /F 2>&1 | ForEach-Object { Say ('taskkill: ' + $_) } }
  for ($k = 0; $k -lt 20; $k++) { $i = Service-Info; if (-not $i -or $i.State -eq 'Stopped') { Say 'SJMR VPN service stopped (killed)'; return $true }; Start-Sleep -Milliseconds 500 }
  return $false
}

function Stop-Postgres($state) {
  # Phase 6 slice 3: the SJMR-PostgreSQL service is stopped through the service manager (a pg_ctl stop would count as a failure
  # and trigger its restart action). Setup starts it again when the PostgreSQL engine stays chosen.
  $svc = Get-Service -Name 'SJMR-PostgreSQL' -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -ne 'Stopped') {
    # Remember it: the setup starts it again at the end (the database is left as it was found; nothing else is changed).
    if ($state) { $state | Add-Member -NotePropertyName pgWasRunning -NotePropertyValue $true -Force; Save-State $state }
    Say 'Service SJMR-PostgreSQL: stopping'
    try { Stop-Service -Name 'SJMR-PostgreSQL' -Force -ErrorAction Stop; $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(90)); Say 'Service SJMR-PostgreSQL: stopped' }
    catch { Say ('Service SJMR-PostgreSQL could not be stopped: ' + $_.Exception.Message) }
  }
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" -ErrorAction SilentlyContinue)) {
    if (-not (Inside ([string]$p.ExecutablePath))) { continue }
    $cl = [string]$p.CommandLine
    if ($cl -match '-D\s+"([^"]+)"' -or $cl -match '-D\s+(\S+)') {
      $data = $Matches[1]
      $pgctl = Join-Path (Split-Path ([string]$p.ExecutablePath) -Parent) 'pg_ctl.exe'
      if ((Test-Path -LiteralPath $pgctl) -and (Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'))) {
        Say ("PostgreSQL (PID {0}): pg_ctl stop -m fast" -f $p.ProcessId)
        $out = Join-Path $env:TEMP 'SJMR-Setup-pgctl.txt'
        try {
          $q = Start-Process -FilePath $pgctl -ArgumentList ('-D "' + $data + '" stop -m fast -w -t 60') -WorkingDirectory (Split-Path $pgctl -Parent) -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError ($out + '.err') -ErrorAction Stop
          if (-not $q.WaitForExit(90000)) { & taskkill.exe /PID $q.Id /T /F *> $null; Say 'pg_ctl stop timed out' } else { Say ('pg_ctl stop exit ' + $q.ExitCode) }
        } catch { Say ('pg_ctl could not start: ' + $_.Exception.Message) }
      }
    }
  }
}

function Kill-All {
  $procs = @(Our-Processes)
  if (-not $procs.Count) { Say 'No SJMR processes running.'; return @() }
  foreach ($p in $procs) {
    if ($Never -contains ([IO.Path]::GetFileNameWithoutExtension([string]$p.Name)).ToLower()) { Say ("Not stopped (Windows process): {0} PID {1}" -f $p.Name, $p.ProcessId); continue }
    Say ("Stopping {0} PID {1} {2}" -f $p.Name, $p.ProcessId, $p.ExecutablePath)
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $KillTimeoutSec) { $left = @(Our-Processes); if (-not $left.Count) { return @() }; Start-Sleep -Milliseconds 500 }
  foreach ($p in @(Our-Processes)) {
    if ($Never -contains ([IO.Path]::GetFileNameWithoutExtension([string]$p.Name)).ToLower()) { continue }
    if ($script:SetupAncestorIds.ContainsKey([int]$p.ProcessId)) {
      # Stop a surviving old app ancestor without killing its child installer.
      Say ("taskkill /F {0} PID {1} (installer ancestor)" -f $p.Name, $p.ProcessId)
      & taskkill.exe /PID $p.ProcessId /F 2>&1 | ForEach-Object { Say ('taskkill: ' + $_) }
    } else {
      Say ("taskkill /F /T {0} PID {1}" -f $p.Name, $p.ProcessId)
      & taskkill.exe /PID $p.ProcessId /T /F 2>&1 | ForEach-Object { Say ('taskkill: ' + $_) }
    }
  }
  Start-Sleep -Seconds 2
  for ($k = 0; $k -lt 10; $k++) { $left = @(Our-Processes); if (-not $left.Count) { return @() }; Start-Sleep -Milliseconds 500 }
  return @(Our-Processes)
}

# The pack supplies the program paths this installer can replace or remove. Never walk books or old setup files.
function Read-LockTargets {
  if (-not $LockList) { throw 'The setup file list is missing.' }
  $paths = @([IO.File]::ReadAllLines($LockList, [Text.Encoding]::UTF8) | Where-Object { $_ })
  if (-not $paths.Count) { throw 'The setup file list is empty.' }
  foreach ($rel in $paths) {
    if ([IO.Path]::IsPathRooted($rel) -or $rel.Contains(':') -or $rel -match '(^|[\\/])\.{1,2}([\\/]|$)' -or $rel -match '^([\\/]|books([\\/]|$))') {
      throw 'The setup file list contains an invalid path.'
    }
    $file = Join-Path $InstallDir $rel
    if (-not $SetupPath -or -not $file.Equals($SetupPath, [StringComparison]::OrdinalIgnoreCase)) { $file }
  }
}

function Locked-Files([string[]]$paths) {
  foreach ($file in $paths) {
    $tmp = $file + '.sjmr-lockcheck'
    try {
      if (-not [IO.File]::Exists($file)) {
        if (-not [IO.File]::Exists($tmp)) { continue }
        [IO.File]::Move($tmp, $file)
      }
      [IO.File]::Move($file, $tmp)
      [IO.File]::Move($tmp, $file)
    } catch {
      if ([IO.File]::Exists($tmp) -and -not [IO.File]::Exists($file)) { try { [IO.File]::Move($tmp, $file) } catch { } }
      $file
    }
  }
}

function Write-Blocked([string]$text) { Say ('BLOCKED: ' + $text); if ($BlockedFile) { [IO.File]::WriteAllText($BlockedFile, $text, $Utf8) } }

if ($Action -eq 'Stop') {
  if ($BlockedFile) { Remove-Item -LiteralPath $BlockedFile -Force -ErrorAction SilentlyContinue }
  try { $targets = @(Read-LockTargets) }
  catch { Write-Blocked ('Could not read the setup file list: ' + $_.Exception.Message); exit 3 }
  $state = Read-State; if (-not $state) { $state = [pscustomobject]@{ serviceSeen = $false; wasRunning = $false; startMode = ''; finished = $false } }
  Say ('Install folder(s): ' + ($Roots -join '; '))
  $svcOk = Stop-Service-Safely $state
  Stop-Postgres $state
  $left = @(Kill-All)
  if (-not $svcOk) { $i = Service-Info; Write-Blocked ("SJMR VPN service ({0}) is still {1}, PID {2}." -f $ServiceName, $i.State, $i.ProcessId); exit 3 }
  if ($left.Count) { $p = $left[0]; Write-Blocked ("{0} (PID {1}) could not be stopped: {2}" -f $p.Name, $p.ProcessId, $(if ($p.ExecutablePath) { $p.ExecutablePath } else { 'program outside the SJMR folder holding an SJMR file' })); exit 3 }
  $scan = [Diagnostics.Stopwatch]::StartNew()
  $locked = @(Locked-Files $targets)
  Say ("Checked {0} setup target(s) in {1:N1} s; {2} blocked." -f $targets.Count, $scan.Elapsed.TotalSeconds, $locked.Count)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($locked.Count -and $sw.Elapsed.TotalSeconds -lt $LockTimeoutSec) {
    Say ("{0} file(s) still locked, retrying: {1}" -f $locked.Count, $locked[0])
    Start-Sleep -Seconds 2
    $left = @(Kill-All)
    $locked = @(Locked-Files $locked)
  }
  if ($locked.Count) {
    $who = @(Our-Processes) | Select-Object -First 1
    if ($who) { Write-Blocked ("{0} (PID {1}) still holds {2}" -f $who.Name, $who.ProcessId, $locked[0]) } else { Write-Blocked ("A program outside SJMR still holds {0} (for example antivirus or a file window). Close it, then Retry." -f $locked[0]) }
    exit 3
  }
  Say 'All SJMR processes stopped; program files are free.'
  exit 0
} else {
  $state = Read-State
  # A successful reinstall also repairs an already stopped service owned by this install.
  # Cancellation omits the switch and restores only what setup itself stopped.
  $repairPostgres = $false
  if ($EnsurePostgresRunning) {
    $owner = Get-CimInstance Win32_Service -Filter "Name='SJMR-PostgreSQL'" -ErrorAction SilentlyContinue
    $repairPostgres = $owner -and ([string]$owner.PathName).IndexOf($InstallDir.TrimEnd('\') + '\pgsql\', [StringComparison]::OrdinalIgnoreCase) -ge 0
    if ($owner -and -not $repairPostgres) { Say 'PostgreSQL service belongs to another install; left unchanged.' }
  }
  # A database that was running before setup must be Running before setup can report a clean
  # finish. Keep pgFinished false on every failure so Retry and a later reopen can restore it.
  if ($repairPostgres -or ($state -and $state.pgWasRunning -and -not $state.pgFinished)) {
    Say ('sc qc SJMR-PostgreSQL: ' + (Run-Sc @('qc', 'SJMR-PostgreSQL')))
    $pg = Get-Service -Name 'SJMR-PostgreSQL' -ErrorAction SilentlyContinue
    if (-not $pg) { Say 'Service SJMR-PostgreSQL: missing after setup; restore FAILED'; exit 6 }
    if ($pg.Status -ne 'Running') {
      try { Start-Service -Name 'SJMR-PostgreSQL' -ErrorAction Stop }
      catch { Say ('Service SJMR-PostgreSQL could not be started: ' + $_.Exception.Message) }
      try { $pg.WaitForStatus('Running', [TimeSpan]::FromSeconds(120)) }
      catch { Say ('Service SJMR-PostgreSQL did not enter Running: ' + $_.Exception.Message) }
      $pg.Refresh()
    }
    Say ('Service SJMR-PostgreSQL after setup: ' + $pg.Status)
    if ($pg.Status -ne 'Running') { Say 'Service SJMR-PostgreSQL: restore FAILED; it has not been marked finished'; exit 6 }
    $state | Add-Member -NotePropertyName pgFinished -NotePropertyValue $true -Force; Save-State $state
  }
  if (-not $state -or -not $state.serviceSeen -or $state.finished) { Say 'Nothing to restore.'; exit 0 }
  $i = Service-Info
  if ($i) {
    $want = Sc-StartType $state.startMode
    Say ("sc config start= {0}: {1}" -f $want, (Run-Sc @('config', $ServiceName, 'start=', $want)))
    if ($state.wasRunning) {
      Say ('sc start: ' + (Run-Sc @('start', $ServiceName)))
      $ok = $false
      for ($k = 0; $k -lt ($ServiceTimeoutSec * 2); $k++) { $i = Service-Info; if ($i -and $i.State -eq 'Running') { $ok = $true; break }; Start-Sleep -Milliseconds 500 }
      Say ("SJMR VPN service after setup: {0}" -f $(if ($ok) { 'Running' } else { $i.State }))
      # Audit BUG-05: a failed restart is NOT marked finished, so Retry really starts the service again.
      if (-not $ok) { exit 3 }
    }
  }
  $state.finished = $true; Save-State $state
  exit 0
}
