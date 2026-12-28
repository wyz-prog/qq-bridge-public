' start-health-watch.vbs - 2026-12-14 moved into daemon-host (worker thread).
' Kept as a thin alias so boot-all.bat keeps working unchanged.
' Undo: restore start-health-watch.vbs.bak from /srv/qq-bridge\state\task-backup\20261213\
Option Explicit
Dim sh
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "/srv/qq-bridge"
sh.Run "cmd /c ""/srv/qq-bridge\start-daemon-host.bat""", 0, False
