@echo off
rem ---------------------------------------------------------------
rem  qq-bridge auto backup  ->  register Windows scheduled tasks
rem  Double-click this file. It needs no admin rights (task runs
rem  as the current user, only while you are logged in).
rem
rem  Normal use: you do NOT need this. The bridge process itself
rem  already backs up every 2 hours (src/bridge.js startBackupLoop).
rem  Run this only if you want backups to keep going while the
rem  bridge is stopped.
rem
rem  Remove later:
rem    schtasks /Delete /TN qq-bridge-backup-hot  /F
rem    schtasks /Delete /TN qq-bridge-backup-full /F
rem ---------------------------------------------------------------
chcp 65001 >nul
setlocal

set "NODE=/srv/tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"
set "SCRIPT=%~dp0backup.mjs"
if not exist "%SCRIPT%" (
  echo [x] backup.mjs not found next to this file: %SCRIPT%
  pause
  exit /b 1
)

echo Node  : %NODE%
echo Script: %SCRIPT%
echo.

schtasks /Create /TN qq-bridge-backup-hot /TR "\"%NODE%\" \"%SCRIPT%\" --quiet" /SC HOURLY /MO 2 /F /IT
schtasks /Create /TN qq-bridge-backup-full /TR "\"%NODE%\" \"%SCRIPT%\" --full --quiet" /SC DAILY /ST 04:10 /F /IT

echo.
schtasks /Query /TN qq-bridge-backup-hot
schtasks /Query /TN qq-bridge-backup-full
echo.
echo Done. Run "node scripts/backup.mjs --status" to see existing backups.
pause
