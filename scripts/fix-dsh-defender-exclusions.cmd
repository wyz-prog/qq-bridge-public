@echo off
setlocal
REM ============================================================
REM  Add Windows Defender exclusions for DSH
REM  Usage: double-click this file -> UAC prompt -> click Yes
REM
REM  Why:
REM    Measured 4001 js/json files (95.9MB), two consecutive reads:
REM      round 1: 35.6s (2.69 MB/s, 8.90 ms/file)
REM      round 2:  5.85s (16.39 MB/s, 1.46 ms/file)
REM    6.1x difference on identical data - the 29.8s gap is MsMpEng
REM    real-time scanning. This matches the 26.3s + 7.3s main-thread
REM    stalls in the DSH boot log (sys time = 2/3 of total).
REM
REM  Rollback: the PS script prints Remove-MpPreference commands at the
REM  end; copy and run them to undo.
REM ============================================================

REM --- admin check: "net session" only succeeds when elevated ---
net session >nul 2>&1
if %errorlevel%==0 goto :run

echo.
echo   Not elevated. Requesting UAC now - please click "Yes".
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-NoExit','-File','%~dp0fix-dsh-defender-exclusions.ps1','-Yes') -Verb RunAs"
if errorlevel 1 (
    echo.
    echo   [X] Elevation cancelled or failed.
    echo       Fallback: right-click this file -^> Run as administrator.
    echo.
    pause
    exit /b 1
)
echo   Elevated window launched (a new PowerShell window is running).
echo   You can close this window; check the new one for results.
echo.
timeout /t 6 >nul
exit /b 0

:run
echo   Already elevated. Running directly...
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0fix-dsh-defender-exclusions.ps1" -Yes
echo.
pause
