<#
  dsh-white-screen-watch.ps1 — 白屏/未响应巡检与保守自愈（2026-12-13）

  背景：白屏分两种——①启动时整段物化撞 4GB 堆，进程直接死（已有 unified-watchdog 拉）；
  ②进程活着但窗口无响应（IsHungAppWindow=true），守护看不出来，用户只看到白屏。
  本脚本补 ②：定期看窗口是否 hung，连续多次才动作；有在途写入时只告警、不重启。

  判定：
    · 窗口存在且 IsHungAppWindow=true 连续 3 次 → 记 alert
    · 若 -Restart 且最近 5 分钟没有任何会话文件写入（没有在途回合）→ 重启 DSH
    · 否则只记 alert，等人工处理
  2026-12-16 补两条护栏（社区对标 systemd StartLimitBurst）：
    · 重启预算：60 分钟内最多 3 次、24 小时内最多 6 次；用尽后只告警不重启（防重启风暴）
    · 重启只走 `node scripts/ops.mjs dsh-restart --idle-minutes 2`，
      不再 Stop-Process 硬杀（硬杀会跳过补丁自检/端口选择，并丢掉「计划内换进程」的意图记录）；
      2026-12-16 晚起不再带 `--force-busy`——零等待 + 跳过在途闸会截断正在生成的那一轮，
      宁可多黑几分钟等 ops 判完空闲，也不要打断她说话

  用法：
    pwsh -NoProfile -File dsh-white-screen-watch.ps1            # 只巡检告警
    pwsh -NoProfile -File dsh-white-screen-watch.ps1 -Restart   # 满足条件时重启
#>
param([switch]$Restart)

$ROOT = '/srv/qq-bridge'
$STATE_FILE = Join-Path $ROOT 'state\white-screen-watch.json'
$ALERT = Join-Path $ROOT 'state\alerts.jsonl'
$LOG = Join-Path $ROOT 'logs\dsh-white-screen-watch.log'
$SESSIONS = '/srv/agent-data\.dsh\sessions'
$EXE = '/srv/DSH-Desktop\DeepSeek Harness.exe'
$HUNG_LIMIT = 3

$win32src = @'
using System;
using System.Runtime.InteropServices;
public class DshWin32 {
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
}
'@
try { Add-Type -TypeDefinition $win32src } catch { }

function Add-Line([string]$path, [string]$text) {
  try {
    $dir = Split-Path -Parent $path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    Add-Content -LiteralPath $path -Value $text
  } catch { }
}

function Write-Log([string]$msg) {
  Add-Line $LOG ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-ddTHH:mm:ss'), $msg)
}

function Write-Alert([string]$kind, [string]$msg, $extra) {
  $obj = [ordered]@{ at = (Get-Date).ToString('o'); kind = $kind; message = $msg }
  if ($extra) { foreach ($k in $extra.Keys) { $obj[$k] = $extra[$k] } }
  Add-Line $ALERT ($obj | ConvertTo-Json -Compress)
  Write-Log "ALERT $kind $msg"
}

$st = @{ consecutive = 0; lastCheck = $null; lastHungAt = $null; lastRestartAt = $null; lastDailyAlert = $null }
if (Test-Path -LiteralPath $STATE_FILE) {
  try {
    $loaded = Get-Content -LiteralPath $STATE_FILE -Raw | ConvertFrom-Json
    foreach ($p in $loaded.PSObject.Properties) { $st[$p.Name] = $p.Value }
  } catch { }
}

$win = Get-Process | Where-Object { $_.ProcessName -eq 'DeepSeek Harness' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$st.lastCheck = (Get-Date).ToString('o')

if (-not $win) {
  Write-Log 'no-window'
  ($st | ConvertTo-Json) | Out-File -LiteralPath $STATE_FILE -Encoding utf8
  exit 0
}

$hung = $false
try { $hung = [DshWin32]::IsHungAppWindow($win.MainWindowHandle) } catch { $hung = $false }
Write-Log ("check hung={0} pid={1}" -f $hung, $win.Id)

if ($hung) {
  $st.consecutive = [int]$st.consecutive + 1
  $st.lastHungAt = (Get-Date).ToString('o')
  Write-Log ("hung #{0} pid={1} title={2}" -f $st.consecutive, $win.Id, $win.MainWindowTitle)
} else {
  if ([int]$st.consecutive -gt 0) { Write-Log 'recovered (window responsive again)' }
  $st.consecutive = 0
}

# 每日体检任务是否还在跑：daily 日志超过 26 小时没更新就告警（6 小时内只报一次）
$dailyLog = Join-Path $ROOT 'logs\dsh-white-screen-daily.log'
$needAlert = $false
if (-not (Test-Path -LiteralPath $dailyLog)) { $needAlert = $true }
elseif (((Get-Date) - (Get-Item -LiteralPath $dailyLog).LastWriteTime).TotalHours -gt 26) { $needAlert = $true }
$lastDailyAlert = $null
if ($st['lastDailyAlert']) { $lastDailyAlert = [datetime]$st['lastDailyAlert'] }
if ($needAlert -and (-not $lastDailyAlert -or ((Get-Date) - $lastDailyAlert).TotalHours -gt 6)) {
  Write-Alert 'daily-missed' '每日体检/搬家任务超过 26 小时没跑' @{ log = $dailyLog }
  $st['lastDailyAlert'] = (Get-Date).ToString('o')
}
if ([int]$st.consecutive -ge $HUNG_LIMIT) {
  # 2026-12-17 改判据：原来是「5 分钟内 session 文件有写入」。
  # 可白屏/卡死的时候本来就不会写文件——这条几乎永远判「不忙」，等于没判，
  # 于是每次都立刻重启，在途回合被整轮丢掉（老大原话：不该强制杀）。
  # 现在先问 ops：它以桥日志 + 模型写出 + 会话写入多来源判在途，
  # 与 `ops dsh-restart` 里那道闸同源，避免白屏脚本和 ops 两套口径互相打架。
  $busy = $false
  try {
    $nodeBusy = '/srv/tools\node\node.exe'
    $opsBusy = Join-Path $ROOT 'scripts\ops.mjs'
    $stOut = & $nodeBusy $opsBusy status --agent=bridge 2>&1 | Out-String
    if ($stOut -match '在途检查：在途') { $busy = $true }
  } catch { }
  # 兜底：ops 不可用（桥接没起 / 超时）时才退回文件信号，窗口与 --idle-minutes 2 对齐
  if (-not $busy) {
    try {
      $cut = (Get-Date).AddMinutes(-2)
      $busy = [bool](Get-ChildItem -LiteralPath $SESSIONS -Recurse -File -Filter 'session.v4.jsonl.zstd' -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -gt $cut } | Select-Object -First 1)
    } catch { }
  }

  Write-Alert 'white-screen-hung' ("窗口连续 {0} 次无响应" -f $st.consecutive) @{
    pid = $win.Id; title = $win.MainWindowTitle; busy = $busy; willRestart = ([bool]$Restart -and -not $busy)
  }

  if ($Restart -and -not $busy) {
    # 2026-12-16 补（社区对标 systemd StartLimitBurst / Kubernetes 探针的失败阈值）：
    # 自动重启必须有预算，否则「重启后仍白屏 → 30 分钟后又重启」会变成重启风暴，
    # 每次都把在途写入和工具调用一起丢掉。预算：60 分钟内最多 3 次、24 小时内最多 6 次，
    # 超了只告警不再动手，等人工处理（告警里带已用次数）。
    $now = Get-Date
    $history = @()
    if ($st['restarts']) { $history = @($st['restarts'] | ForEach-Object { [datetime]$_ }) }
    $history = @($history | Where-Object { ($now - $_).TotalHours -le 24 })
    $lastHour = @($history | Where-Object { ($now - $_).TotalMinutes -le 60 }).Count
    $lastDay = $history.Count
    if ($lastHour -ge 3 -or $lastDay -ge 6) {
      Write-Alert 'white-screen-restart-throttled' ("重启预算用尽，本轮只告警：60 分钟 {0}/3、24 小时 {1}/6" -f $lastHour, $lastDay) @{
        pid = $win.Id; title = $win.MainWindowTitle; consecutive = $st.consecutive
      }
      $st['restarts'] = @($history | ForEach-Object { $_.ToString('o') })
    } else {
    try {
      # 2026-12-16 改：不再 Stop-Process 硬杀（违反「DSH 只准 ops dsh-restart」红线，
      # 硬杀会跳过补丁校验/端口选择/密钥注入，还把「计划内换进程」的意图记录弄丢）。
      # 交给 ops：它自己写 intent、跑自检、走启动器。
      $node = '/srv/tools\node\node.exe'
      $ops = Join-Path $ROOT 'scripts\ops.mjs'
      $reason = "white-screen-watch：连续 {0} 次无响应且无在途写入" -f $st.consecutive
      # 2026-12-16 晚改：原来这里是 `--idle-minutes 0 --force-busy` —— 零等待 + 明确跳过在途闸，
      # 等于放弃了 ops 自己那道更准的检查（ops.mjs 里写着「零等待必须同时给 --force-busy，会留痕」，
      # 起因就是老大在「小吉的家」跑任务时被 --idle-minutes 0 打断过）。
      # 现在改成等 2 分钟静默、不带 --force-busy：白屏时本来就没有会话写入，2 分钟立刻就满足，
      # 恢复速度基本不变；但万一真有在途回合，ops 会拦住它，最多等到 --timeout-minutes 后
      # 返回失败、这里只告警——**宁可多黑几分钟，不截断正在生成的那一轮**。
      $out = & $node $ops dsh-restart --idle-minutes 2 --timeout-minutes 10 --reason=$reason 2>&1
      $code = $LASTEXITCODE
      Add-Line $LOG ("ops dsh-restart exit={0}" -f $code)
      if ($code -eq 0) {
        $st.consecutive = 0
        $st.lastRestartAt = (Get-Date).ToString('o')
        $history += (Get-Date)
        $st['restarts'] = @($history | ForEach-Object { $_.ToString('o') })
        Write-Log 'restarted via ops dsh-restart after hung'
        Write-Alert 'white-screen-restarted' '连续无响应且无在途写入，已通过 ops dsh-restart 重启 DSH' @{ via = 'ops'; exit = $code }
      } else {
        Write-Log ("ops dsh-restart 失败 exit={0}：{1}" -f $code, ($out | Select-Object -Last 3) -join ' | ')
        Write-Alert 'white-screen-restart-failed' ("ops dsh-restart exit={0}" -f $code) @{ tail = (($out | Select-Object -Last 3) -join ' | ') }
      }
    } catch {
      Write-Log ("restart failed: {0}" -f $_.Exception.Message)
      Write-Alert 'white-screen-restart-failed' $_.Exception.Message
    }
    }
  }
}

($st | ConvertTo-Json) | Out-File -LiteralPath $STATE_FILE -Encoding utf8

exit 0


