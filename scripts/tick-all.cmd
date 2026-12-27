@echo off
rem tick-all: one minute tick for every short job on this machine. Exits when done.
"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\tick-all.mjs" 1>>"/srv/qq-bridge\state\tick-all.out" 2>&1
