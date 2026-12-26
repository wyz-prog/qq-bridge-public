@echo off
rem Daily white-screen health + self-echo + qq send health + auto move (2026-12-13)
rem Mode is driven by state\dsh-auto-move-config.json: execAfter switches dry->exec, mode=off stops it.
setlocal
set NODE=/srv/tools\node\node.exe
set SCRIPTS=/srv/qq-bridge\scripts
set LOG=/srv/qq-bridge\logs\dsh-white-screen-daily.log

echo [%date% %time%] daily start >> "%LOG%"
"%NODE%" "%SCRIPTS%\dsh-white-screen-health.mjs" >> "%LOG%" 2>&1
"%NODE%" "%SCRIPTS%\dsh-self-echo-report.mjs" >> "%LOG%" 2>&1
"%NODE%" "%SCRIPTS%\dsh-qq-send-health.mjs" >> "%LOG%" 2>&1
"%NODE%" "%SCRIPTS%\scenes-report.mjs" >> "%LOG%" 2>&1
"%NODE%" "%SCRIPTS%\dsh-session-auto-move.mjs" >> "%LOG%" 2>&1
echo [%date% %time%] daily end >> "%LOG%"
endlocal
