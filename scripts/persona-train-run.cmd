@echo off
rem persona-train weekly runner (ASCII only, no non-ASCII paths on purpose)
setlocal enabledelayedexpansion
cd /d /srv/qq-bridge
if not exist "state\persona-train" mkdir "state\persona-train"

set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%D\node.exe" set "NODE=%%D\node.exe"
  )
)
if not defined NODE (
  echo [%DATE% %TIME%] node not found, abort >> "state\persona-train\run.log"
  exit /b 9
)

echo [%DATE% %TIME%] start run with !NODE! >> "state\persona-train\run.log"
"!NODE!" "/srv/qq-bridge\scripts\persona-train.mjs" run >> "state\persona-train\run.log" 2>&1
echo [%DATE% %TIME%] exit=!ERRORLEVEL! >> "state\persona-train\run.log"
exit /b 0
