param(
  [Parameter(Mandatory = $true)][string]$InstallDir
)
$ErrorActionPreference = 'Stop'
try {
  $exe = Join-Path $InstallDir 'app-window\sjmracc.exe'
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'The installed app was not found.' }
  # Ask the interactive desktop's Explorer to launch it. An elevated setup may be running as a DIFFERENT administrator;
  # starting Electron directly would use that administrator's profile, not the actual user's settings.
  $shell = New-Object -ComObject Shell.Application
  [object]$desktopHandle = 0
  $desktop = $shell.Windows().FindWindowSW(0, 0, 8, [ref]$desktopHandle, 1)
  if ($null -eq $desktop) { throw 'The signed-in desktop is not available.' }
  $desktop.Document.Application.ShellExecute($exe, '', $InstallDir, 'open', 1)
  exit 0
} catch {
  # Never fall back to an elevated launch under the wrong Windows user.
  Write-Output 'SJMR could not open in the signed-in Windows user profile. Open it from the Start menu after closing setup.'
  exit 1
}
