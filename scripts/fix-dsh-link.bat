@echo off
setlocal
chcp 65001 >nul

set "TARGET=%USERPROFILE%\.dsh"
set "LINKROOT=%USERPROFILE%.dsh"

net session >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo ==========================================================
echo  Repair broken diary links in  Xiao Ji's home  (ENOENT)
echo ==========================================================
echo.
echo  Cause : Markdown ate the backslash, so links point to
echo          %USERPROFILE%.dsh\...  which does not exist.
echo  Fix   : Create a directory junction so the broken path
echo          resolves to the real  %USERPROFILE%\.dsh  folder.
echo          Nothing is moved, copied or deleted.
echo.

if not exist "%TARGET%\worlds" (
  echo [ERROR] Not found: %TARGET%\worlds
  echo         Aborting. Nothing was changed.
  echo.
  pause
  exit /b 1
)

if exist "%LINKROOT%\worlds" (
  echo [SKIP] Junction already exists.
) else (
  if not exist "%LINKROOT%" mkdir "%LINKROOT%"
  mklink /J "%LINKROOT%\worlds" "%TARGET%\worlds"
  if errorlevel 1 (
    echo [ERROR] mklink failed.
    echo.
    pause
    exit /b 1
  )
)

echo.
echo ----------------------------------------------------------
if exist "%LINKROOT%\worlds\default\diary\2026-10-27.md" (
  echo   OK   Diary reachable through the repaired path.
  echo        Old links in chat should open now.
) else (
  echo   FAIL Could not verify the repaired path.
)
echo ----------------------------------------------------------
echo.
pause
