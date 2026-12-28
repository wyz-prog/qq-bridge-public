<#
hide-task-windows.ps1
用途：把“直接调用控制台程序”的计划任务改成走 run-hidden.exe（GUI 子系统、无控制台），
      从而不再每次触发弹黑窗；任务原逻辑、触发器和权限一概不动。
背景：2026-12-13 排查确认，本机 5 分钟/10 分钟一跳的窗口来自 qq-bridge / DSH 系列计划任务，
      它们直接 Execute node.exe / powershell.exe，Task Scheduler 会为其创建可见控制台。
用法：pwsh -File /srv/qq-bridge\scripts\hide-task-windows.ps1            # 应用
      pwsh -File /srv/qq-bridge\scripts\hide-task-windows.ps1 -Verify    # 应用并实跑两个幂等任务验证
前提：/srv/qq-bridge\scripts\run-hidden.exe 已编译存在（源码 run-hidden.cs）。
回滚：备份 XML 在 /srv/qq-bridge\state\task-backup\<时间戳>\，用 Register-ScheduledTask -Xml 还原。
#>
param([switch]$Verify)

$ErrorActionPreference = 'Stop'
$launcher = '/srv/qq-bridge\scripts\run-hidden.exe'
if (-not (Test-Path $launcher)) { throw "缺少 $launcher，先用 csc 编译 run-hidden.cs" }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "/srv/qq-bridge\state\task-backup\$stamp"
New-Item -ItemType Directory -Path $backup -Force | Out-Null

# 任务名 => 原命令行（不含 run-hidden），cwd 可选
$tmpCleanup = Join-Path $env:USERPROFILE 'WorkBuddy\2026-12-06-12-28-44\cleanup-temp.ps1'
$targets = [ordered]@{
  'qq-bridge-task-tick'        = @{ Cmd = '"/srv/360Downloads\node.exe" "/srv/qq-bridge\scripts\task-tick.mjs"' }
  'DSH-White-Screen-Watch'     = @{ Cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "/srv/qq-bridge\scripts\dsh-white-screen-watch.ps1" -Restart' }
  'DSH-LedgerLockHeal'         = @{ Cmd = '"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\heal-ledger-lock.mjs" --apply' }
  'DSH-Home-Pointer-Guard'     = @{ Cmd = '"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\dsh-home-pointer-guard.mjs" --fix' }
  'DSH-Session-Size-Guard'     = @{ Cmd = '"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\dsh-session-size-guard.mjs" --quiet' }
  'DSH-Persona-Daily-Snapshot' = @{ Cmd = '"/srv/tools\node\node.exe" "/srv/qq-bridge\scripts\persona-daily-snapshot.mjs"' }
  'DSH-Session-Auto-Move'      = @{ Cmd = 'cmd.exe /c /srv/qq-bridge\scripts\dsh-white-screen-daily.cmd' }
  'qq-bridge-arch-gate'        = @{ Cmd = 'cmd.exe /c /srv/qq-bridge\scripts\arch-gate-daily.cmd' }
  'QQBridge-RecycleBinClean'   = @{ Cmd = 'cmd.exe /c "set CODEBUDDY_SAFE_DELETE_ENABLED=0 && /srv/tools\node\node.exe /srv/qq-bridge\scripts\auto-clean-recycle-bin.mjs --purge-machine-cache --days=0 --apply"' }
  'WeeklyTempCleanup'          = @{ Cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$tmpCleanup`"" }
  'GameModeWatchdogKeepAlive'  = @{ Cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File /srv/Apps\game-mode\bootstrap-check.ps1'; Cwd = '/srv/Apps\game-mode' }
  'GSV-Watchdog-Auto'          = @{ Cmd = 'cmd.exe /c "/srv/qq-bridge\start-gpt-sovits.bat"' }
}

foreach ($name in $targets.Keys) {
  $t = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if (-not $t) { Write-Output "SKIP $name（任务不存在）"; continue }
  Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath (Join-Path $backup "$name.xml") -Encoding UTF8
  if ($t.Actions.Count -gt 1) { Write-Output "SKIP $name（多动作，手工处理）"; continue }

  $arg = $targets[$name].Cmd
  if ($targets[$name].Cwd) { $arg = "--cwd `"$($targets[$name].Cwd)`" $arg" }
  $newAction = New-ScheduledTaskAction -Execute $launcher -Argument $arg
  Set-ScheduledTask -TaskName $name -Action $newAction | Out-Null
  $chk = Get-ScheduledTask -TaskName $name
  $wd = if ($targets[$name].Cwd) { " cwd=$($targets[$name].Cwd)" } else { '' }
  Write-Output "OK $name -> run-hidden.exe $arg$wd  [触发=$($chk.Triggers.Count) 权限=$($chk.Principal.LogonType)]"
}

Write-Output "备份目录：$backup"

if ($Verify) {
  foreach ($name in 'qq-bridge-task-tick', 'DSH-LedgerLockHeal') {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    Start-ScheduledTask -TaskName $name
    do { Start-Sleep -Milliseconds 200; $st = (Get-ScheduledTask -TaskName $name).State } while ($st -ne 'Ready' -and $sw.Elapsed.TotalSeconds -lt 30)
    $info = Get-ScheduledTask -TaskName $name | Get-ScheduledTaskInfo
    Write-Output ("验证 {0}: 耗时={1}s 结果=0x{2:X} 状态={3}" -f $name, [Math]::Round($sw.Elapsed.TotalSeconds, 1), $info.LastTaskResult, $st)
  }
}
