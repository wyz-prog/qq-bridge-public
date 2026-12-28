@echo off
rem arch-gate daily read-only collection.
rem Scheduled task qq-bridge-arch-gate runs this daily at 21:40.
rem Runs the arch check once; node itself appends one utf8 line to .task-state\arch-gate.jsonl.
rem Does not touch source, does not restart processes, does not change .githooks.
rem Manual rerun: run this file, or node scripts\arch-gate.mjs --record
rem
rem 2026-12-27 history (ASCII only on purpose: this file must stay readable under codepage 936):
rem   old body captured node stdout with `for /f`, cmd decoded utf8 as GBK -> 20 of 25
rem   JSONL lines got U+FFFD mojibake. Now node writes the line itself (--record, utf8),
rem   and --record also skips a second write within 5 minutes (two schedulers fired 21:40).
setlocal
cd /d "%~dp0.."
if not exist ".task-state" mkdir ".task-state"
rem logs\ must exist before the 2>> redirect below: without it the whole command line
rem fails, node never runs, and exit /b 0 hides it (review finding a5a82c7).
if not exist "logs" mkdir "logs"

set "NODE=/srv/tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"

rem exit code 0 green / 1 red / 2 tool error; the record is already written by node,
rem so this batch always returns 0 to the task scheduler.
"%NODE%" scripts\arch-gate.mjs --record >nul 2>>logs\arch-gate-cron.log
exit /b 0
