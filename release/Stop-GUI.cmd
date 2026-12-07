@echo off
rem ============================================================
rem  Northrealm Feather . Portable GUI Stopper
rem  Stops the running Feather GUI by freeing its listen port.
rem  Port is read from config\feather.json (top-level "port"),
rem  with 3000 as fallback, so a user-changed port still works.
rem  Uses only system PowerShell. This file is ASCII-only.
rem ============================================================
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "FEATHER_HOME=%ROOT%"

set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul 2>&1

rem Resolve candidate ports: config port first, then 3000 fallback.
set "CFG=%ROOT%\config\feather.json"
set "GPORT="
for /f "delims=" %%p in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $c = Get-Content -LiteralPath '%CFG%' -Raw -ErrorAction Stop | ConvertFrom-Json; if ($c.port) { [int]$c.port } } catch { }" 2^>nul') do set "GPORT=%%p"
if defined GPORT (
  set "PORTLIST=%GPORT%,3000"
) else (
  set "PORTLIST=3000"
)

echo   Stopping Feather GUI ...
echo   Candidate ports: %PORTLIST%
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ports = '%PORTLIST%' -split ',' | ForEach-Object { $v = 0; if ([int]::TryParse($_.Trim(), [ref]$v) -and $v -gt 0) { $v } } | Select-Object -Unique;" ^
  "$found = $false;" ^
  "foreach ($port in $ports) {" ^
  "  $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue;" ^
  "  if (-not $c) { continue };" ^
  "  $found = $true;" ^
  "  $owners = $c | Select-Object -ExpandProperty OwningProcess -Unique;" ^
  "  foreach ($procId in $owners) {" ^
  "    if ($procId -gt 0) {" ^
  "      try { Stop-Process -Id $procId -Force -ErrorAction Stop; Write-Host ('  Stopped PID ' + $procId + ' on port ' + $port) }" ^
  "      catch { Write-Host ('  Could not stop PID ' + $procId + ' on port ' + $port + ' : ' + $_.Exception.Message) }" ^
  "    }" ^
  "  }" ^
  "}" ^
  "if (-not $found) { Write-Host '  No Feather GUI process found (already stopped).'; exit 0 }" ^
  "Start-Sleep -Milliseconds 900;" ^
  "$left = @(); foreach ($port in $ports) { if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $left += $port } }" ^
  "if ($left.Count -gt 0) { Write-Host ('  WARNING: still listening on ' + ($left -join ', ') + '. Close the Start-GUI window manually.'); exit 1 }" ^
  "Write-Host '  Feather GUI stopped.'; exit 0"

set "RC=%ERRORLEVEL%"

if defined OLDCP chcp %OLDCP% >nul 2>&1
endlocal & exit /b %RC%
