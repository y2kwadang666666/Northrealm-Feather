@echo off
rem ============================================================
rem  Northrealm Feather . Portable GUI Stopper
rem  Stops the running Feather GUI by freeing port 3000.
rem  Uses ONLY bundled PowerShell (system built-in). Never relies
rem  on system PATH. This file is intentionally ASCII-only.
rem ============================================================
setlocal EnableExtensions

set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul 2>&1

echo   Stopping Feather GUI on port 3000 ...
echo.

rem Find and kill every process holding 127.0.0.1:3000 (or *:3000)
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if (-not $c) { Write-Host '  No Feather GUI process found on port 3000 (already stopped).'; exit 0 }; $pids = $c | Select-Object -ExpandProperty OwningProcess -Unique; foreach ($p in $pids) { if ($p -gt 0) { try { Stop-Process -Id $p -Force -ErrorAction Stop; Write-Host (\"  Stopped process PID $p\") } catch { Write-Host (\"  Could not stop PID $p : \" + $_.Exception.Message) } } }; Start-Sleep -Milliseconds 800; $left = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($left) { Write-Host '  WARNING: port 3000 still in use. Close the Start-GUI window manually.'; exit 1 } else { Write-Host '  Feather GUI stopped.'; exit 0 }"

set "RC=%ERRORLEVEL%"

if defined OLDCP chcp %OLDCP% >nul 2>&1
endlocal & exit /b %RC%
