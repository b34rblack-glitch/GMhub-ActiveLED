@echo off
rem ── Arcane Conclave — Treasury Ledger : Windows launcher ──
rem Double-click this file. It starts the local ledger and opens your browser.
rem Keep the window that appears OPEN while you work; close it to stop.
cd /d "%~dp0"
title Arcane Conclave - Treasury Ledger
echo Starting Arcane Conclave - Treasury Ledger...
echo.

rem Prefer Python (smoothest). Probe with -V so the Microsoft Store alias doesn't count.
py -3 -V >nul 2>nul
if not errorlevel 1 (
  py -3 "%~dp0server.py"
  goto :end
)
python -V >nul 2>nul
if not errorlevel 1 (
  python "%~dp0server.py"
  goto :end
)
python3 -V >nul 2>nul
if not errorlevel 1 (
  python3 "%~dp0server.py"
  goto :end
)

echo Python was not found - starting the built-in PowerShell server instead.
echo (Tip: installing Python from the Microsoft Store gives the smoothest experience.)
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"

:end
echo.
echo The ledger has stopped. You can close this window.
pause >nul
