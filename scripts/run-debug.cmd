@echo off
setlocal
cd /d "%~dp0"

if not defined BOSS_HELPER_HOME set "BOSS_HELPER_HOME=%LOCALAPPDATA%\BossJobHelper"
set "BOSS_HELPER_NO_DIALOG=1"

echo ============================================================
echo  BOSS Job Helper - debug launcher
echo  Data home: %BOSS_HELPER_HOME%
echo  Exe      : %~dp0BossJobHelper.exe
echo ============================================================
echo.

if not exist "%~dp0BossJobHelper.exe" (
  echo [ERROR] BossJobHelper.exe not found next to this script.
  pause
  exit /b 2
)

"%~dp0BossJobHelper.exe"
set "EXITCODE=%ERRORLEVEL%"

echo.
echo ------------------------------------------------------------
echo  Exit code: %EXITCODE%
echo  App log  : %BOSS_HELPER_HOME%\logs\app-*.log
echo  Boot log : %BOSS_HELPER_HOME%\logs\boot.log
echo ------------------------------------------------------------
pause
exit /b %EXITCODE%
