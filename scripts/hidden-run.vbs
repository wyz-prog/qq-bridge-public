' hidden-run.vbs - run a command with a truly hidden window (SW_HIDE)
' Why: node spawn(..., { detached: true, windowsHide: true }) still creates a
' visible console on Windows 11 (measured 2026-11-19: console host count 9 -> 10).
' WScript.Shell.Run with window style 0 is the pattern already used by the
' autostart .vbs files, and it has never popped a window.
' Usage: wscript.exe //B //NoLogo hidden-run.vbs cmd /c "/srv/path\start-x.bat"
Set sh = CreateObject("WScript.Shell")
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If InStr(a, " ") > 0 Then a = """" & a & """"
  If cmd <> "" Then cmd = cmd & " "
  cmd = cmd & a
Next
If cmd = "" Then WScript.Quit 2
sh.Run cmd, 0, False
