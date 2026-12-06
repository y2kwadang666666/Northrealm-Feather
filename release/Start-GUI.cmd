@echo off
rem ============================================================
rem  Northrealm Feather . Portable GUI Launcher
rem  Starts the built-in chat GUI (Node HTTP + SSE) on 127.0.0.1.
rem  Uses ONLY the bundled runtime. Never relies on system PATH.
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

echo   Starting Feather GUI on http://127.0.0.1:3000
echo   (Keep this window open. Close it to stop the GUI.)
echo.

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
