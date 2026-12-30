# SJMR "Check this PC" (2026-11-03). Advice only: reads the PC's memory, processor, disk and Windows version and says in plain words
# whether SJMR will run smoothly. It changes nothing, needs no administrator rights and never blocks an install.
# Used by the setup (before anything is installed) and by About > Check this PC.
#   powershell -NoProfile -ExecutionPolicy Bypass -File pc-check.ps1 -Out result.json [-InstallDir C:\SJMR] [-DataDir D:\books] [-Role server|client]
#   -FactsFile facts.json  : use these facts instead of reading the PC (tests)
#   -TextOut report.txt    : also write the advice as plain text (the setup page shows it)
#   -ProgressOut base      : write the progress while it runs: base.pct (0..100, 100 only after every file is written) and base.step
#                            (what it is doing now); the setup's Compatibility check screen reads both
# ASCII only: Windows PowerShell 5.1 reads a file without a byte order mark in the ANSI code page.
param(
  [string]$Out = "",
  [string]$InstallDir = "",
  [string]$DataDir = "",
  [string]$Role = "server",
  [string]$FactsFile = "",
  [string]$TextOut = "",
  [string]$ProgressOut = ""
)
$ErrorActionPreference = "Continue"

function Step([int]$pct, [string]$text) {
  if (-not $ProgressOut) { return }
  try {
    [System.IO.File]::WriteAllText($ProgressOut + ".step", $text, (New-Object System.Text.UTF8Encoding($false)))
    [System.IO.File]::WriteAllText($ProgressOut + ".pct", [string]$pct, (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
}

function Get-DriveFacts([string]$Path) {
  $r = @{ drive = ""; freeGb = -1; type = "unknown" }
  try {
    if (-not $Path) { return $r }
    $root = [System.IO.Path]::GetPathRoot($Path)
    if (-not $root -or $root.Length -lt 2) { return $r }
    $letter = $root.Substring(0, 1).ToUpper()
    $r.drive = $letter + ":"
    $d = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $letter + ":'") -ErrorAction Stop
    if ($d -and $d.FreeSpace -ne $null) { $r.freeGb = [math]::Round($d.FreeSpace / 1GB, 1) }
    try {
      $pd = Get-Partition -DriveLetter $letter -ErrorAction Stop | Get-Disk -ErrorAction Stop | Get-PhysicalDisk -ErrorAction Stop
      $t = [string]$pd.MediaType
      if ($t -eq "SSD") { $r.type = "ssd" } elseif ($t -eq "HDD") { $r.type = "hdd" }
    } catch { }
  } catch { }
  return $r
}

function Read-Facts {
  Step 8 "Reading Windows and memory"
  $f = @{ windowsBuild = 0; windowsCaption = ""; is64 = $true; ramGb = 0.0; ramFreeGb = 0.0; cores = 0; logical = 0; cpu = ""; install = @{}; data = @{} }
  try {
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
    $f.windowsBuild = [int]$os.BuildNumber
    $f.windowsCaption = [string]$os.Caption
    $f.ramGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
    $f.ramFreeGb = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  } catch { }
  try { $f.is64 = [Environment]::Is64BitOperatingSystem } catch { }
  Step 30 "Reading the processor"
  try {
    $cpus = @(Get-CimInstance Win32_Processor -ErrorAction Stop)
    $f.cpu = [string]$cpus[0].Name
    $f.cores = [int](($cpus | Measure-Object -Property NumberOfCores -Sum).Sum)
    $f.logical = [int](($cpus | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum)
  } catch { }
  $inst = $InstallDir; if (-not $inst) { $inst = $env:SystemDrive + "\" }
  $dat = $DataDir; if (-not $dat) { $dat = $inst }
  Step 45 "Checking the drive for the program"
  $f.install = Get-DriveFacts $inst
  Step 70 "Checking the drive for the books"
  $f.data = Get-DriveFacts $dat
  return $f
}

function Add-Advice([System.Collections.ArrayList]$list, [string]$level, [string]$text) {
  [void]$list.Add(@{ level = $level; text = $text })
}

function Get-Advice($f, [string]$role) {
  $a = New-Object System.Collections.ArrayList
  if ($f.windowsBuild -gt 0 -and $f.windowsBuild -lt 17763) { Add-Advice $a "warn" "This Windows version is too old for SJMR. Update Windows first (Windows 10 version 1809 or newer)." }
  if (-not $f.is64) { Add-Advice $a "warn" "SJMR needs 64-bit Windows." }
  if ($f.ramGb -gt 0) {
    if ($f.ramGb -lt 4) { Add-Advice $a "warn" ("This PC has " + $f.ramGb + " GB memory. SJMR will probably be slow. 8 GB or more is recommended.") }
    elseif ($f.ramGb -lt 8) { Add-Advice $a "note" ("This PC has " + $f.ramGb + " GB memory. It is enough for one or two users; 8 GB is smoother.") }
  }
  if ($f.ramGb -gt 0 -and $f.ramFreeGb -gt 0) {
    if ($f.ramFreeGb -lt 1.5) { Add-Advice $a "warn" ("Only " + $f.ramFreeGb + " GB memory is free now. Close other programs before you use SJMR, or add memory.") }
    elseif ($f.ramFreeGb -lt 2.5) { Add-Advice $a "note" ("About " + $f.ramFreeGb + " GB memory is free now. Closing other programs helps SJMR stay fast.") }
  }
  if ($f.logical -gt 0) {
    if ($f.logical -lt 2) { Add-Advice $a "warn" "This PC has one processor core. SJMR may be slow." }
    elseif ($f.logical -lt 4) { Add-Advice $a "note" ("This PC has " + $f.logical + " processor cores. It is fine for one user; 4 or more cores are smoother.") }
  }
  $sameDrive = ($f.install -and $f.data -and $f.install.drive -and $f.install.drive -eq $f.data.drive)
  $pairs = New-Object System.Collections.ArrayList
  [void]$pairs.Add(@("program", $f.install))
  if (-not $sameDrive) { [void]$pairs.Add(@("books", $f.data)) }
  foreach ($pair in $pairs) {
    $d = $pair[1]
    if ($d -and $d.freeGb -ge 0) {
      if ($d.freeGb -lt 3) { Add-Advice $a "warn" ("Only " + $d.freeGb + " GB is free on drive " + $d.drive + " (" + $pair[0] + "). Free some space: safety copies of the books need room.") }
      elseif ($d.freeGb -lt 10) { Add-Advice $a "note" ("Drive " + $d.drive + " (" + $pair[0] + ") has " + $d.freeGb + " GB free. 10 GB or more is advised because of safety copies.") }
    }
  }
  $hdd = ($f.data -and $f.data.type -eq "hdd") -or ($f.install -and $f.install.type -eq "hdd")
  if ($hdd) { Add-Advice $a "note" "The books are on a hard disk (HDD). Saving and start-up are slower than on an SSD; an SSD helps most." }
  if ($role -eq "server") {
    if (($f.ramGb -gt 0 -and $f.ramGb -lt 8) -or $hdd) { Add-Advice $a "note" "This will be the main PC that other computers and phones connect to. For that, an SSD and 8 GB memory or more are advised." }
  }
  return $a
}

Step 3 "Starting"
try {
  $facts = $null
  if ($FactsFile -and (Test-Path -LiteralPath $FactsFile)) { $facts = Get-Content -LiteralPath $FactsFile -Raw | ConvertFrom-Json } else { $facts = Read-Facts }
  Step 90 "Preparing the advice"
  $advice = Get-Advice $facts $Role
  $level = "ok"
  foreach ($x in $advice) { if ($x.level -eq "warn") { $level = "warn" } elseif ($x.level -eq "note" -and $level -ne "warn") { $level = "note" } }
  $summary = switch ($level) {
    "ok"   { "This PC is fine for SJMR Accounting." }
    "note" { "This PC will run SJMR Accounting. We advise the following to keep it smooth:" }
    default { "This PC may struggle with SJMR Accounting. Please read the points below. You can still continue." }
  }
  $result = [ordered]@{ ok = $true; level = $level; summary = $summary; advice = @($advice); facts = $facts }
} catch {
  $result = [ordered]@{ ok = $false; level = "unknown"; summary = "The PC could not be checked. You can continue."; advice = @(); facts = @{} }
}
if ($TextOut) {
  try {
    $lines = New-Object System.Collections.ArrayList
    [void]$lines.Add([string]$result.summary)
    if ($result.advice.Count -gt 0) { [void]$lines.Add(""); foreach ($x in $result.advice) { [void]$lines.Add("- " + $x.text) } }
    $fx = $result.facts
    if ($fx -and $fx.ramGb) {
      [void]$lines.Add("")
      $disk = ""
      if ($fx.install -and $fx.install.freeGb -ge 0) { $disk = " Drive " + $fx.install.drive + " has " + $fx.install.freeGb + " GB free" + $(if ($fx.install.type -eq "ssd") { " (SSD)." } elseif ($fx.install.type -eq "hdd") { " (hard disk)." } else { "." }) }
      [void]$lines.Add("This PC: " + $fx.ramGb + " GB memory (" + $fx.ramFreeGb + " GB free now), " + $fx.logical + " processor cores." + $disk)
    }
    [System.IO.File]::WriteAllText($TextOut, ($lines -join "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
}
$json = $result | ConvertTo-Json -Depth 6
if ($Out) { [System.IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false))) } else { $json }
Step 100 "Finished"
exit 0
