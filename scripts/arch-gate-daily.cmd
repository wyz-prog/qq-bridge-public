@echo off
rem ── arch-gate 每日采集（只读）──────────────────────────────────
rem 由 Windows 计划任务 qq-bridge-arch-gate 每天 21:40 调用。
rem 只做一件事：跑一次架构体检，把结果一行一条追加到 .task-state\arch-gate.jsonl。
rem 不改源码、不重启进程、不动 .githooks。
rem 手工补跑：直接运行本文件，或 node scripts\arch-gate.mjs（看人话版）
setlocal enabledelayedexpansion
cd /d "%~dp0.."
if not exist ".task-state" mkdir ".task-state"

set "NODE=/srv/tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"

set "OUT=.task-state\arch-gate.jsonl"
set "GOT="
for /f "usebackq delims=" %%L in (`"%NODE%" scripts\arch-gate.mjs --jsonl 2^>nul`) do (
  set "GOT=1"
  >>"%OUT%" echo %%L
)
if not defined GOT >>"%OUT%" echo {"at":"%DATE% %TIME%","mode":"error","pass":false,"note":"arch-gate produced no output"}
exit /b 0