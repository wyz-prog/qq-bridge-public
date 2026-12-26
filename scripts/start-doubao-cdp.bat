@echo off
chcp 65001 >nul
start "" "/srv/Doubao\app\Doubao.exe" --remote-debugging-port=9444 --no-first-run --no-default-browser-check
echo Doubao launched with CDP port 9444
