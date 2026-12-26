@echo off
rem Manual clean-launch entry for DSH.
rem 2026-12-16: this was the only one of three launch paths with no existence check
rem (boot-all.bat has tasklist, dsh-restart-safe.ps1 kills first). Double-click twice
rem meant two main instances -> both fight over .credentials.yaml.lock ->
rem connection(required) times out after 2s -> black main window.
rem Guard: exit 3 = a main instance already exists (its window was activated), do not start.
set ELECTRON_RUN_AS_NODE=
set NODE_OPTIONS=
set HTTP_PROXY=
set HTTPS_PROXY=
set http_proxy=
set https_proxy=
set ALL_PROXY=
set all_proxy=
set CODEBUDDY_SERVICE_PROXY_URL=
"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\dsh-instance-guard.mjs" --before-launch >nul 2>&1
if errorlevel 3 exit /b 0
start "" /min "/srv/DSH-Desktop\DeepSeek Harness.exe"