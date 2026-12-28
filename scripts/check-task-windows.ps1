# check-task-windows.ps1 — 计划任务「会不会闪控制台窗口」巡检（2026-12-19）
#
# 症状：桌面每隔几分钟冒出一个黑窗，一闪就没，标题是 node.exe / powershell.exe 的路径。
#
# 根因（实测 + 社区共识）：以登录用户身份（Interactive only）运行的计划任务，直接执行
# 控制台程序时 Task Scheduler 必然给它建一个**可见**控制台。加 -WindowStyle Hidden 也来不及
# —— 控制台是先建出来再被隐藏的。稳的做法只有两种：
#   ① wscript.exe + WScript.Shell.Run(cmd, 0)（本机现成 /srv/qq-bridge\scripts\hidden-run.vbs）
#   ② 改成「Run whether user is logged on or not」（本机 S4U 被策略拒，走不通）
# 判据：枚举所有启用中的任务，动作 exe 是控制台程序、且不是 wscript 包装 → 报警。
#
# 用法：pwsh -NoProfile -File /srv/qq-bridge\scripts\check-task-windows.ps1 [-Json]
# 退出码：0 = 全部已隐藏；1 = 有可疑任务；2 = 取不到任务列表

param([switch]$Json)
$ErrorActionPreference = 'Stop'

$consoleLeaf = '^(?i:powershell|pwsh|node|cmd|python|pythonw|curl|git|bash|wsl)\.exe$'
$rows = @()
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  foreach ($t in $svc.GetFolder('\').GetTasks(1)) {
    $d = $t.Definition
    if ($t.State -eq 1) { continue }                 # 1 = Disabled
    if ($t.Name -match '^\\?Microsoft\\') { continue }
    foreach ($a in $d.Actions) {
      if ($a.Type -ne 0) { continue }                # 0 = 启动程序
      $p = ([string]$a.Path).Trim().Trim('"')   # COM 回来常带一层引号："/srv/tools\node\node.exe"
      if (-not $p) { continue }
      if ($p -match '(?i)wscript\.exe$') { continue }
      if ($p -match '(?i)explorer\.exe$') { continue }
      if ((Split-Path -Leaf $p) -notmatch $consoleLeaf) { continue }
      $rows += [pscustomobject]@{
        name = $t.Name
        path = $p
        args = ([string]$a.Arguments)
        logon = [string]$d.Principal.LogonType
      }
    }
  }
} catch {
  Write-Output "[check-task-windows] 取不到计划任务列表：$($_.Exception.Message)"
  exit 2
}

if ($Json) {
  $rows | ConvertTo-Json -Depth 3
} else {
  Write-Output "[check-task-windows] 直跑控制台程序的启用任务：$($rows.Count) 个"
  foreach ($r in $rows) {
    Write-Output "  ⚠ $($r.name)"
    Write-Output "      $($r.path) $($r.args)"
  }
  if ($rows.Count -gt 0) {
    Write-Output '  改法：动作换成 wscript.exe //B //NoLogo "/srv/qq-bridge\scripts\hidden-run.vbs" <原命令>'
  }
}
exit ($(if ($rows.Count -gt 0) { 1 } else { 0 }))
