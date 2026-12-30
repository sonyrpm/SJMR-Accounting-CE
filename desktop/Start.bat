@echo off
cd /d "%~dp0"
if not exist "%~dp0node.exe" (
  echo Missing node.exe. Run SJMR-Accounting-Setup.exe again.
  pause
  exit /b 1
)
if not exist "%~dp0run.mjs" (
  echo Missing run.mjs. Run SJMR-Accounting-Setup.exe again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0Start-SJMR.ps1"
if errorlevel 1 (
  echo Could not start SJMR Accounting.
  pause
  exit /b 1
)
