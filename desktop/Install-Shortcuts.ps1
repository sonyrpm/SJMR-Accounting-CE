# SJMR Accounting - Desktop, Start menu, and taskbar shortcuts.
# Called by the NSIS installer and uninstaller. Never touches books\pgdata.
param(
  [Parameter(Mandatory = $true)][ValidateSet("Install", "Uninstall", "Stop")][string]$Mode,
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [string]$AlsoDir = "",
  [ValidateSet("Server")][string]$Role = "Server",
  [switch]$Prompt
)

$ErrorActionPreference = "Continue"
$InstallDir = $InstallDir.TrimEnd("\")
$AppName = "SJMR Accounting"
# Windows PowerShell 5.1 reads a file without BOM in the ANSI code page: a literal em dash became a closing quote on US-English
# Windows (parse error, exit 1). Keep this file ASCII; the shortcut names still use the real em dash.
$Dash = [string][char]0x2014
$AppId = "SJMR.Accounting"
$Ico = Join-Path $InstallDir "SJMR.ico"
$Electron = Join-Path $InstallDir "app-window\sjmracc.exe"
if (-not (Test-Path $Electron)) { $Electron = Join-Path $InstallDir "app-window\electron.exe" }  # copies installed before Fix 91
$Ps1 = Join-Path $InstallDir "Start-SJMR.ps1"
$Desktop = [Environment]::GetFolderPath("Desktop")
$Programs = Join-Path ([Environment]::GetFolderPath("StartMenu")) "Programs"
$PublicDesktop = [Environment]::GetFolderPath("CommonDesktopDirectory")
$PinnedDir = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
$QuickLaunch = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch"

$ServerLnkNames = @("$AppName.lnk", "$AppName $Dash Server.lnk")

function Get-ShortcutFolders {
  @($Desktop, $PublicDesktop, $Programs, $PinnedDir, $QuickLaunch) | Where-Object { $_ }
}

function Test-PathBoundary([string]$Child, [string]$Root) {
  if (-not $Child -or -not $Root) { return $false }
  $c = $Child.TrimEnd("\")
  $r = $Root.TrimEnd("\")
  if ($c.Equals($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  # Directory boundary. ExecutablePath.StartsWith($root) would treat SJMRAccountingOffice as inside SJMRAccounting.
  return $c.StartsWith($r + "\", [StringComparison]::OrdinalIgnoreCase)
}

function Get-SjmrProcesses([string]$Root) {
  if (-not $Root) { return @() }
  $root = $Root.TrimEnd("\")
  try {
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -match "^(node|sjmracc|electron)\.exe$" -and
        $_.ExecutablePath -and
        (Test-PathBoundary $_.ExecutablePath $root)
      }
  } catch { @() }
}

function Get-SjmrBooksProcesses([string]$Root) {
  $serverPid = ((Get-Content -LiteralPath (Join-Path $Root "server.pid") -ErrorAction SilentlyContinue | Select-Object -First 1) + "").Trim()
  Get-SjmrProcesses $Root | Where-Object {
    $_.Name -ieq "node.exe" -and (
      [string]$_.ProcessId -eq $serverPid -or $_.CommandLine -match '(?:^|[\\/\s"])run\.mjs(?:["\s]|$)'
    )
  }
}

function Stop-SjmrApp {
  param([switch]$GracefulFirst)
  $roots = @($InstallDir, $AlsoDir) | Where-Object { $_ } | ForEach-Object { $_.TrimEnd("\") } | Select-Object -Unique
  $procs = @()
  foreach ($root in $roots) { $procs += @(Get-SjmrProcesses $root) }
  if ($Prompt -and $procs.Count -gt 0) {
    Add-Type -AssemblyName PresentationFramework | Out-Null
    $msg = "SJMR Accounting is currently running and will be closed to continue the update. Any unsaved work should be saved first. Continue?"
    $r = [System.Windows.MessageBox]::Show($msg, "SJMR Accounting", "YesNo", "Warning")
    if ($r -ne "Yes") { exit 2 }
  }
  if ($GracefulFirst -or $Prompt) {
    # Setup already has permission to close. The app's normal close command would ask again.
    foreach ($root in $roots) {
      if (-not @(Get-SjmrBooksProcesses $root).Count) { continue }
      $ready = Join-Path $root "server.ready"
      if (Test-Path $ready) {
        $port = ((Get-Content $ready -Raw -ErrorAction SilentlyContinue) + "").Trim()
        if ($port -match '^\d+$') {
          try {
            $headers = @{}
            $tokenFile = Join-Path $root "host-open.token"
            if (Test-Path $tokenFile) {
              $tok = ((Get-Content $tokenFile -Raw -ErrorAction SilentlyContinue) + "").Trim()
              if ($tok) { $headers["X-SJMR-Host-Token"] = $tok }
            }
            Invoke-WebRequest -Uri "http://127.0.0.1:$port/__desktop/shutdown" -Method POST -Headers $headers -UseBasicParsing -TimeoutSec 8 | Out-Null
          } catch { }
        }
      }
    }
    $deadline = (Get-Date).AddSeconds(30)
    do {
      $books = @($roots | ForEach-Object { Get-SjmrBooksProcesses $_ })
      if (-not $books.Count) { break }
      Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $deadline)
    if ($books.Count) { Write-Output "The SJMR books server did not finish closing."; exit 3 }
  }
  foreach ($root in $roots) {
    $pidFile = Join-Path $root "server.pid"
    if (-not ($GracefulFirst -or $Prompt) -and (Test-Path $pidFile)) {
      $old = ((Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1) + "").Trim()
      if ($old) { Stop-Process -Id $old -Force -ErrorAction SilentlyContinue }
    }
    try {
      Get-SjmrProcesses $root | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch { }
  }
  Start-Sleep -Milliseconds 700
}

function Set-LnkAppUserModelId([string]$LnkPath, [string]$Id) {
  if (-not (Test-Path $LnkPath)) { return }
  # Here-string closer MUST start at column 0 (Windows PowerShell 5.1).
  $code = @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
[ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPersistFile {
  void GetClassID(out Guid pClassID);
  [PreserveSig] int IsDirty();
  void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
  void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
  void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
  void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
}
[StructLayout(LayoutKind.Sequential, Pack = 4)]
public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
[StructLayout(LayoutKind.Sequential)]
public struct PROPVARIANT {
  public short vt, wReserved1, wReserved2, wReserved3;
  public IntPtr data1; public IntPtr data2;
}
[ComImport, Guid("886D8EEB-8CF2-4446-8A1A-BDD7F5286C43"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore {
  uint GetCount(out uint cProps);
  uint GetAt(uint iProp, out PROPERTYKEY pkey);
  uint GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
  uint SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
  uint Commit();
}
public static class LnkAppId {
  public static void Set(string path, string appId) {
    Guid CLSID_ShellLink = new Guid("00021401-0000-0000-C000-000000000046");
    object sl = Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_ShellLink));
    IPersistFile pf = (IPersistFile)sl;
    pf.Load(path, 0);
    IPropertyStore ps = (IPropertyStore)sl;
    PROPERTYKEY pk = new PROPERTYKEY();
    pk.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    pk.pid = 5;
    PROPVARIANT pv = new PROPVARIANT();
    pv.vt = 31;
    pv.data1 = Marshal.StringToCoTaskMemUni(appId);
    ps.SetValue(ref pk, ref pv);
    ps.Commit();
    pf.Save(path, true);
    Marshal.FreeCoTaskMem(pv.data1);
  }
}
'@
  try {
    if (-not ([System.Management.Automation.PSTypeName]"LnkAppId").Type) {
      Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop | Out-Null
    }
    [LnkAppId]::Set($LnkPath, $Id)
  } catch { }
}

function New-AppLnk([string]$LnkPath) {
  $dir = Split-Path $LnkPath
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($LnkPath)
  if (Test-Path $Electron) {
    $s.TargetPath = $Electron
    $s.Arguments = ""
  } else {
    $ps = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
    $s.TargetPath = $ps
    $s.Arguments = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Ps1`""
    $s.WindowStyle = 7
  }
  $s.WorkingDirectory = $InstallDir
  $s.Description = "SJMR Accounting - offline books on this PC"
  if (Test-Path $Ico) { $s.IconLocation = "$Ico,0" }
  $s.Save()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($ws) | Out-Null
  Set-LnkAppUserModelId $LnkPath $AppId
}

function Invoke-PinVerb([string]$LnkPath, [string]$Verb) {
  if (-not (Test-Path $LnkPath)) { return }
  try {
    $shell = New-Object -ComObject Shell.Application
    $folder = $shell.NameSpace((Split-Path $LnkPath))
    if (-not $folder) { return }
    $item = $folder.ParseName((Split-Path $LnkPath -Leaf))
    if (-not $item) { return }
    $item.InvokeVerb($Verb)
  } catch { }
}

function Get-LnkTarget([string]$LnkPath) {
  try {
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut($LnkPath)
    $target = [string]$s.TargetPath
    [System.Runtime.Interopservices.Marshal]::ReleaseComObject($ws) | Out-Null
    return $target
  } catch { return "" }
}

function Test-OwnedShortcut([string]$LnkPath) {
  if (-not (Test-Path $LnkPath)) { return $false }
  $target = Get-LnkTarget $LnkPath
  if (-not $target) { return $false }
  return (Test-PathBoundary $target $InstallDir)
}

function Remove-OwnedShortcuts([string[]]$Names) {
  foreach ($folder in (Get-ShortcutFolders)) {
    foreach ($name in $Names) {
      $p = Join-Path $folder $name
      if (Test-OwnedShortcut $p) { Remove-Item $p -Force -ErrorAction SilentlyContinue }
    }
  }
}

function Install-Shortcuts {
  Remove-OwnedShortcuts $ServerLnkNames
  New-Item -ItemType Directory -Force -Path $Programs | Out-Null
  # One shortcut only (the older "- Server" name is removed above when this install owns it).
  foreach ($name in @("$AppName.lnk")) {
    New-AppLnk (Join-Path $Desktop $name)
    New-AppLnk (Join-Path $Programs $name)
  }
  $startLnk = Join-Path $Programs "$AppName.lnk"
  Invoke-PinVerb $startLnk "taskbarpin"
  try {
    if (-not (Test-Path $PinnedDir)) { New-Item -ItemType Directory -Force -Path $PinnedDir | Out-Null }
    Copy-Item $startLnk (Join-Path $PinnedDir "$AppName.lnk") -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path $QuickLaunch)) { New-Item -ItemType Directory -Force -Path $QuickLaunch | Out-Null }
    Copy-Item $startLnk (Join-Path $QuickLaunch "$AppName.lnk") -Force -ErrorAction SilentlyContinue
  } catch { }
}

function Uninstall-Shortcuts {
  $startLnk = Join-Path $Programs "$AppName $Dash Server.lnk"
  Invoke-PinVerb $startLnk "taskbarunpin"
  Remove-OwnedShortcuts $ServerLnkNames
}

if ($Mode -eq "Stop") {
  try {
    Stop-SjmrApp -GracefulFirst
    # Not running (a fresh install) is success. Only a program that is still running after the close is a failure (exit 3).
    $deadline = (Get-Date).AddSeconds(10)
    do {
      $left = @()
      foreach ($root in (@($InstallDir, $AlsoDir) | Where-Object { $_ })) { $left += @(Get-SjmrProcesses $root.TrimEnd("\")) }
      if ($left.Count -eq 0) { break }
      Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    if ($left.Count -gt 0) { Write-Output ("SJMR Accounting is still running: " + (($left | ForEach-Object { $_.Name }) -join ", ")); exit 3 }
  } catch {
    # An error while closing is not a reason to stop setup; only a program that is verifiably still running is (exit 3).
    Write-Output ("Close SJMR Accounting: " + $_.Exception.Message)
    $left = @()
    try { foreach ($root in (@($InstallDir, $AlsoDir) | Where-Object { $_ })) { $left += @(Get-SjmrProcesses $root.TrimEnd("\")) } } catch { }
    if ($left.Count -gt 0) { exit 3 }
  }
  exit 0
}
if ($Mode -eq "Uninstall") { Stop-SjmrApp; Uninstall-Shortcuts; exit 0 }
Stop-SjmrApp
Install-Shortcuts
exit 0
