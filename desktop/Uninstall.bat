@echo off
setlocal EnableDelayedExpansion
title SJMR Accounting — Uninstall
echo.
echo   This removes the program from this PC.
echo   Your books stay in the app profile unless you also delete them.
echo   To keep a copy first: open the app → Settings → Download books file.
echo.
set /p YES=Type YES to uninstall: 
if /I not "%YES%"=="YES" (
  echo Cancelled.
  pause
  exit /b 0
)
set "DEST=%LOCALAPPDATA%\SJMRAccounting"
if exist "%DEST%\server.pid" (
  set /p PID=<"%DEST%\server.pid"
  if defined PID taskkill /F /PID !PID! >nul 2>&1
)
del /F /Q "%USERPROFILE%\Desktop\SJMR Accounting.lnk" >nul 2>&1
del /F /Q "%PUBLIC%\Desktop\SJMR Accounting.lnk" >nul 2>&1
del /F /Q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\SJMR Accounting.lnk" >nul 2>&1
if exist "%DEST%\books" (
  echo   Books kept in %DEST%\books\pgdata
  echo   Use Windows Apps and Features to remove the program. The books folder is never deleted.
) else (
  rmdir /S /Q "%DEST%" >nul 2>&1
)
netsh advfirewall firewall delete rule name="SJMR Accounting LAN" >nul 2>&1
echo Removed. No VBS files were used.
pause
