@echo off
rem her-life: tick once a minute, exit right away (no resident process).
"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\her-life-runner.mjs" --once 1>>"/srv/qq-bridge\state\her-life-tick.out" 2>&1
