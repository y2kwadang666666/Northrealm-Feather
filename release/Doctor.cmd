@echo off
rem ============================================================
rem  NRF . Northrealm Feather . Doctor
rem  Prints environment, program root and model-service status.
rem  Model service being offline must NOT be reported as a
rem  program failure (WO-002 2.4).
rem ============================================================
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "FEATHER_HOME=%ROOT%"

set "NODE=%ROOT%\runtime\node\node.exe"
set "APP=%ROOT%\app\cli\main.mjs"

if not exist "%NODE%" goto :no_node

set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul 2>&1

echo.
echo === Runtime ===
"%NODE%" --version
echo.
echo === Feather ===
"%NODE%" "%APP%" doctor
set "RC=%ERRORLEVEL%"
echo.
pause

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
