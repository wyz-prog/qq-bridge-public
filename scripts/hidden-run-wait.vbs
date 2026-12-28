' hidden-run-wait.vbs - run a command with a truly hidden window (SW_HIDE) AND wait
' Why: hidden-run.vbs is fire-and-forget (Run cmd, 0, False), so the caller never
' gets an exit code and Task Scheduler reports 0x0 even when the job failed.
' This variant uses the third Run() argument (bWaitOnReturn = True) and exits with
' the child's code, so "Last Run Result" in Task Scheduler means something.
' Usage: wscript.exe //B //NoLogo hidden-run-wait.vbs cmd /c "/srv/path\start-x.bat"
Set sh = CreateObject("WScript.Shell")
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If InStr(a, " ") > 0 Then a = """" & a & """"
  If cmd <> "" Then cmd = cmd & " "
  cmd = cmd & a
Next
If cmd = "" Then WScript.Quit 2
code = sh.Run(cmd, 0, True)
WScript.Quit code
