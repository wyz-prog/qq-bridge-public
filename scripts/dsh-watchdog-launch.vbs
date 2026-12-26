' 启动 DSH watchdog（无窗口）。计划任务只调用这个 vbs，避免黑窗。
Dim sh : Set sh = CreateObject("WScript.Shell")
sh.Run """/srv/DSH-Desktop\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"" ""/srv/qq-bridge\scripts\dsh-watchdog.mjs""", 0, False