@echo off
rem ============================================================
rem  NRF . Northrealm Feather . Upgrade Helper
rem  Migrates user config, conversation data and workspace from
rem  an older extracted package folder into this new one.
rem  Usage: Upgrade.cmd --from "<old package folder>" [--dry-run]
rem  This file is intentionally ASCII-only.
rem ============================================================
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "FEATHER_HOME=%ROOT%"
set "NODE=%ROOT%\runtime\node\node.exe"
set "APP=%ROOT%\app\cli\upgrade.mjs"

if not exist "%NODE%" goto :no_node
if not exist "%APP%" goto :no_app

set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul 2>&1

echo.
echo   Northrealm Feather . Upgrade tool
echo   ---------------------------------
echo   Usage: Upgrade.cmd --from "old-package-folder" [--dry-run]
echo   Migrates config\feather.json, data\ and workspace\ from the old package.
echo.

"%NODE%" "%APP%" %*
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" echo   Done. You can start the new version with Start-GUI.cmd
if not "%RC%"=="0" echo   Upgrade did not finish (exit %RC%). See the message above.
echo.

pause
if defined OLDCP chcp %OLDCP% >nul 2>&1
endlocal & exit /b %RC%

:no_node
echo   Missing runtime: %NODE%
pause
endlocal & exit /b 3

:no_app
echo   Missing upgrade script: %APP%
pause
endlocal & exit /b 4
