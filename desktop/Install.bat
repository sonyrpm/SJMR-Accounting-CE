@echo off
setlocal
title SJMR Accounting — Install
cd /d "%~dp0"
if not exist "%~dp0node.exe" (
  echo Unzip the full installer first, then double-click Install.bat.
  echo node.exe was not found in this folder.
  pause
  exit /b 1
)
if not exist "%~dp0SJMR.ico" (
  echo SJMR.ico is missing from this folder.
  pause
  exit /b 1
)
if exist "%~dp0Install-SJMR.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0Install-SJMR.ps1"
  if not errorlevel 1 exit /b 0
)
echo.
echo   Installing SJMR Accounting on this PC...
set "DEST=%LOCALAPPDATA%\SJMRAccounting"
mkdir "%DEST%" >nul 2>&1
xcopy /E /I /Y /Q "%~dp0*" "%DEST%\" >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$dest = Join-Path $env:LOCALAPPDATA 'SJMRAccounting'; ^
   $ico = Join-Path $dest 'SJMR.ico'; ^
   $ps1 = Join-Path $dest 'Start-SJMR.ps1'; ^
   $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'; ^
   $ws = New-Object -ComObject WScript.Shell; ^
   foreach ($lnk in @( ^
     (Join-Path ([Environment]::GetFolderPath('Desktop')) 'SJMR Accounting.lnk'), ^
     (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\SJMR Accounting.lnk') ^
   )) { ^
     $dir = Split-Path $lnk; New-Item -ItemType Directory -Force -Path $dir | Out-Null; ^
     $s = $ws.CreateShortcut($lnk); ^
     $s.TargetPath = $ps; ^
     $s.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File \"' + $ps1 + '\"'; ^
     $s.WorkingDirectory = $dest; ^
     $s.WindowStyle = 7; ^
     $s.Description = 'SJMR Accounting — offline books on this PC'; ^
     $s.IconLocation = $ico + ',0'; ^
     $s.Save() }"
echo.
echo   Installed. Desktop shortcut: SJMR Accounting
echo   Sign in: admin / admin
echo   Other PCs on LAN: start this PC first, then open the address shown on the login screen.
netsh advfirewall firewall delete rule name="SJMR Accounting LAN" >nul 2>&1
netsh advfirewall firewall add rule name="SJMR Accounting LAN" dir=in action=allow program="%DEST%\node.exe" enable=yes >nul 2>&1
call "%DEST%\Start.bat"
pause
