' Logon entry: start the autonomous scheduler watchdog hidden (2026-12-07).
' The watchdog keeps autonomous-scheduler.mjs --loop alive and restarts it on exit.
' Run arg 0 = SW_HIDE, so no visible window ever appears.
Option Explicit

Dim ws
Set ws = CreateObject("WScript.Shell")
ws.CurrentDirectory = "/srv/qq-bridge"
ws.Run "cmd /c ""/srv/qq-bridge\start-autonomous-watchdog.bat""", 0, False
