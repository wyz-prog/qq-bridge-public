# 安全重启 DSH：强杀到 0 -> 清陈旧凭据锁 -> 启动 -> 只看启动后的新日志判定就绪
# 用法：& '/srv/qq-bridge\scripts\dsh-restart-safe.ps1' [-TimeoutSec 240]
#
# 为什么需要它（2026-12-13 两次事故，硬证据）：
#   1) 强杀 DSH 会留下 ~/.dsh/.credentials.yaml.lock（内容是死掉的 pid）。
#      connection（required）等这个锁 30 秒 -> FAILED ->
#      "StartupError: 1 required plugin did not activate" -> 整个启动被拒绝。
#      看起来像“本体崩溃”，其实根本没跑起来。
#   2) <用户目录>\.dsh 是 junction -> /srv/agent-data\.dsh。
#      junction 路径上 rm / Test-Path 会误判，必须用 D 盘真实路径删锁。
#   3) 只杀主进程不干净时，Electron 单实例锁会让新实例秒退，
#      日志还停在旧 pid 的 tick 上 —— 所以必须杀到 0。
#   4) 判定就绪不能 Get-Content -Tail，会读到上一次启动的“未就绪 0”，
#      必须记录日志偏移，只看本次新增内容。
#   5) 【2026-12-15 补闸】原脚本只护“锁/单实例/日志偏移”，完全不护“会话”。
#      2026-12-15 11:56 直接跑的后果：打断 group:<group-id> 第 7 轮
#      （11:55:42 正在压缩上下文 + 刚设好识图模型），消息只能重新入队，
#      随后 DSH 卡在账本锁上整整 5 分钟不 accept 新连接。
#      老大原话：「以后重启 DSH 都要等他会话空闲时刻」。
#      => 第 0 步必须先读桥接 /api/status 的 busyTurns，非空就等，等到超时就拒重启。
#      只有显式 -SkipIdleCheck 才跳过（用于 DSH 已经死透、桥接自己都 dshReady=false 的抢救场景）。

param([int]$TimeoutSec = 240, [int]$WaitIdleSec = 180, [int]$ConsolePort = 0, [switch]$SkipIdleCheck, [switch]$DryRun)
$ErrorActionPreference = 'SilentlyContinue'

$cfgPath = '/srv/qq-bridge\config.json'
$cfg = Get-Content -LiteralPath $cfgPath -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
if ($ConsolePort -gt 0) { $consolePort = $ConsolePort }
elseif ($cfg.consolePort) { $consolePort = $cfg.consolePort }
else { $consolePort = 3100 }
$consoleToken = $cfg.consoleToken
$idleLog = '/srv/qq-bridge\state\dsh-restart.log'

function Write-IdleLog([string]$msg) {
    $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Add-Content -LiteralPath $idleLog -Value $line -ErrorAction SilentlyContinue
}

Write-Host '[0/5] 会话空闲闸（老大规矩：不许打断进行中的回合）'
$idle = $null
if ($SkipIdleCheck) {
    Write-Host '      -SkipIdleCheck 已指定：跳过空闲检查（仅限抢救场景）' -ForegroundColor Yellow
    Write-IdleLog 'idlegate: SKIPPED by -SkipIdleCheck'
    $idle = @{ ok = $true; reason = 'skipped' }
} else {
    $deadlineIdle = (Get-Date).AddSeconds($WaitIdleSec)
    $sawBusy = $false
    while ($true) {
        $idle = $null
        try {
            $r = Invoke-RestMethod -Uri "http://127.0.0.1:$consolePort/api/status" `
                -Headers @{ 'x-console-token' = $consoleToken } -TimeoutSec 8 -ErrorAction Stop
            $busy = @($r.busyTurns)
            $idle = @{
                ok          = ($busy.Count -eq 0)
                busy        = $busy
                dshReady    = $r.dshReady
                mode        = $r.mode
                wait        = $r.pendingWakeLongestWaitMs
                unreachable = $false
            }
        } catch {
            # 端点不可达：只有「本轮开头就一直不可达」才当作没有可观察的回合。
            # 一旦之前看到过忙，后面不可达不能当空闲放行（可能桥接正在重启，回合是真的）。
            $idle = @{ ok = $false; busy = @(); unreachable = $true }
        }
        if ($idle.ok) { break }
        if ($idle.unreachable -and -not $sawBusy) { $idle.ok = $true; $idle.reason = 'bridge-unreachable'; break }
        if ($idle.unreachable) { $sawBusy = $true }
        elseif ($idle.busy.Count -gt 0) { $sawBusy = $true }
        if ((Get-Date) -ge $deadlineIdle) { break }
        $names = ($idle.busy | ForEach-Object { if ($_.key) { $_.key } elseif ($_.sessionKey) { $_.sessionKey } else { '?' } }) -join ','
        if (-not $names) { $names = '（端点暂时不可达，但此前有回合在跑）' }
        Write-Host ("      有回合在跑：[{0}]，等 5s（剩 {1}s）" -f $names, [int]($deadlineIdle - (Get-Date)).TotalSeconds)
        Start-Sleep -Seconds 5
    }
    if (-not $idle.ok) {
        $names = ($idle.busy | ForEach-Object { if ($_.key) { $_.key } elseif ($_.sessionKey) { $_.sessionKey } else { '?' } }) -join ','
        if (-not $names) { $names = '未知（端点不可达，此前观察到忙）' }
        Write-Host ("      拒绝重启：等了 {0}s 仍有回合在跑 [{1}]" -f $WaitIdleSec, $names) -ForegroundColor Red
        Write-Host '      要抢救就显式加 -SkipIdleCheck，否则等它跑完再来。' -ForegroundColor Red
        Write-IdleLog ("idlegate: REFUSED busy=[{0}]" -f $names)
        exit 3
    }
    Write-Host ("      空闲确认：busyTurns=0 dshReady={0} mode={1}" -f $idle.dshReady, $idle.mode) -ForegroundColor Green
    Write-IdleLog ("idlegate: OK busyTurns=0 dshReady={0} mode={1}" -f $idle.dshReady, $idle.mode)
}

if ($DryRun) {
    Write-Host '      -DryRun 已指定：闸门通过后停止，不动进程' -ForegroundColor Yellow
    exit 0
}

$exe  = '/srv/DSH-Desktop\DeepSeek Harness.exe'
$log  = '/srv/agent-data\.dsh\logs\boot-timeline.log'
$lock = '/srv/agent-data\.dsh\.credentials.yaml.lock'

Write-Host '[1/4] 停止现有 DSH 进程（循环杀到 0）'
for ($i = 0; $i -lt 6; $i++) {
    $p = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'DeepSeek' })
    if ($p.Count -eq 0) { break }
    $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
}
$left = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'DeepSeek' }).Count
Write-Host "      剩余进程: $left"
if ($left -gt 0) { Write-Host '      警告：仍有残留，单实例锁可能让新实例秒退' -ForegroundColor Yellow }

Write-Host '[2/4] 清理陈旧凭据锁'
if ([System.IO.File]::Exists($lock)) {
    [System.IO.File]::Delete($lock); Write-Host '      已删除 .credentials.yaml.lock'
} else { Write-Host '      无锁，跳过' }
Get-ChildItem '/srv/agent-data\.dsh' -Filter '.credentials.yaml.lock.takeover-*' -Force |
    ForEach-Object { [System.IO.File]::Delete($_.FullName); Write-Host "      已删除 $($_.Name)" }

# 2026-12-15 12:0x：【账本锁】进程已杀到 0，此时 ledger 锁里的 pid 必然已死，
# 但 heal 只按“stale 且 pid 不在”清，而卡死的进程 pid 还活着时永远不清。
# 现象：51855 LISTEN 但新连接一律 ECONNREFUSED（backlog 满），8326 回
#       `{"message":"Ledger is busy; preserving pending changes for retry"}`。
# 处理：把锁目录整体挪到备份名（不删），新实例从干净状态起。
$ledgerLock = '/srv/agent-data\.dsh\storages\cost-meter\ledger.json.lock'
if (Test-Path -LiteralPath $ledgerLock) {
    $bk = "$ledgerLock.dead-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
    Move-Item -LiteralPath $ledgerLock -Destination $bk -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $bk) {
        Write-Host "      已隔离账本死锁 -> $(Split-Path -Leaf $bk)"
        Add-Content -LiteralPath $idleLog -Value ("{0} ledger-lock: quarantined -> {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $bk)
    } else {
        Write-Host '      账本锁隔离失败（可能被占用），继续启动'
    }
} else { Write-Host '      账本锁无残留，跳过' }

Write-Host '[3/4] 记录日志位置并启动'
$fs0 = [System.IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
$pos = $fs0.Length
$fs0.Dispose()
$proc = Start-Process $exe -PassThru
Write-Host "      启动 pids: $($proc.Id)"

Write-Host "[4/4] 等待就绪（最多 $TimeoutSec 秒，只看新日志）"
$buf = New-Object System.Text.StringBuilder
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$verdict = 'timeout'
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $fs = [System.IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    $fs.Seek($pos, 'Begin') | Out-Null
    $sr = New-Object System.IO.StreamReader($fs)
    $chunk = $sr.ReadToEnd()
    $pos = $fs.Position
    $sr.Dispose(); $fs.Dispose()
    if ($chunk) { [void]$buf.Append($chunk) }
    $t = $buf.ToString()
    if ($t -match '未就绪 0') { $verdict = 'ready'; break }
    if ($t -match 'boot-timeline disposed|startup failed') { $verdict = 'failed'; break }
}

$t = $buf.ToString()
if ($verdict -eq 'ready') {
    $line = (($t -split "`n") | Where-Object { $_ -match '未就绪 0' } | Select-Object -Last 1)
    Write-Host "就绪：$line" -ForegroundColor Green
    exit 0
}

if ($verdict -eq 'failed') {
    Write-Host '启动失败。相关日志：' -ForegroundColor Red
    ($t -split "`n") | Where-Object { $_ -match 'ERR |startup failed|disposed' } | Select-Object -Last 8 | ForEach-Object { Write-Host "  $_" }
    exit 1
}

Write-Host "超时 $TimeoutSec 秒未就绪。最后 5 行：" -ForegroundColor Red
($t -split "`n") | Select-Object -Last 5 | ForEach-Object { Write-Host "  $_" }
exit 1