@echo off
rem ============================================================
rem  Northrealm Feather . Portable GUI Launcher
rem  Starts the built-in chat GUI (Node HTTP + SSE) and opens it
rem  in the default browser. Uses ONLY the bundled runtime.
rem  Port resolution matches the server: FEATHER_GUI_PORT > config port > 3000.
rem  Pass /nobrowser to skip auto-opening the browser.
rem  This file is intentionally ASCII-only.
rem ============================================================
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "FEATHER_HOME=%ROOT%"
set "NODE=%ROOT%\runtime\node\node.exe"
set "APP=%ROOT%\app\gui\server.mjs"

if not exist "%NODE%" goto :no_node
if not exist "%APP%" goto :no_app

rem Keep the console UTF-8 so Chinese output is not garbled
set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul 2>&1

rem --- Resolve effective port (same precedence as the server) ---
set "GPORT=%FEATHER_GUI_PORT%"
if not defined GPORT (
  set "CFG=%ROOT%\config\feather.json"
  for /f "delims=" %%p in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $c = Get-Content -LiteralPath '%CFG%' -Raw -ErrorAction Stop | ConvertFrom-Json; if ($c.port) { [int]$c.port } } catch { }" 2^>nul') do set "GPORT=%%p"
)
if not defined GPORT set "GPORT=3000"
set "GURL=http://127.0.0.1:%GPORT%"

echo.
echo   ============================================================
echo    Northrealm Feather  .  Feather Agent
echo   ============================================================
echo    URL     %GURL%
echo    Port    %GPORT%     (change it in Settings, then restart)
echo    Data    %ROOT%\data
echo.
echo    Keep this window open. Closing it stops the GUI.
echo    To stop it from anywhere, run  Stop-GUI.cmd
echo   ============================================================
echo.

rem --- Auto-open the browser unless /nobrowser was passed ---
set "SKIPOPEN="
echo %* | find /i "nobrowser" >nul && set "SKIPOPEN=1"
if not defined SKIPOPEN (
  rem Wait ~2s so the HTTP server is listening before the browser connects
  start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process '%GURL%'" >nul 2>&1
)

"%NODE%" "%APP%"
set "RC=%ERRORLEVEL%"

if defined OLDCP chcp %OLDCP% >nul 2>&1
endlocal & exit /b %RC%

:no_node
chcp 65001 >nul 2>&1
type "%ROOT%\messages\err-no-node.txt"
echo.
echo   Missing: %NODE%
echo.
pause
endlocal & exit /b 3

:no_app
chcp 65001 >nul 2>&1
type "%ROOT%\messages\err-no-app.txt"
echo.
echo   Missing: %APP%
echo.
pause
endlocal & exit /b 4
