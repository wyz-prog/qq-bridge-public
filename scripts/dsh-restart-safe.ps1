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

param([int]$TimeoutSec = 240, [int]$WaitIdleSec = 180, [int]$ConsolePort = 0, [int]$DshQuietSec = 60, [switch]$SkipIdleCheck, [switch]$DryRun)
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

# 2026-12-27 补：DSH 侧「最近一次写入距今多少秒」。
# 为什么需要：上面的 busyTurns 只统计**桥接自己发起的回合**。老大直接在 DSH 窗口里
# 跟她对话时桥接不知道，busyTurns 仍是 0，闸就判「空闲」放行。
# 现场：2026-12-26 深夜 dsh-restart.log 连续 7 次 idlegate: OK busyTurns=0，
# 随后 DSH 窗口报「任务已停止｜DSH 进程在本轮完成前退出」。闸没坏，是看错了地方。
# 她思考/调工具/压缩上下文时会持续写 cost-meter 账本、session 文件与日志，
# 所以「60 秒内 DSH 侧有写入」是不依赖桥接、能反映她是否在干活的一条判据。
# 2026-12-27：加心跳排除。现场：等满 180s 仍判「DSH 侧 3 秒前有写入」，
# 实测 3 个持续写者全是后台维护心跳，不是回合：
#   storages\cost-meter\ledger.json.native-search-coverage.json（1.4s）
#   logs\credentials-lock-heal.log / -state.json（1.3s / 8s）
#   logs\config-cache.log（11.5s）
# 而真正的回合迹象 sessions\**\session.v4.jsonl.zstd 已静默 236s。
# 判据把心跳当回合 → 永远等不到静默 → 只能 -SkipIdleCheck 强杀，反而打断回合。
# 排除只针对「证实为周期性维护写」的文件；新增心跳源要在这里补一行并写明现场数据。
$script:DshHeartbeatPatterns = @(
    'native-search-coverage\.json$'      # cost-meter 覆盖度快照，周期写
    'credentials-lock-heal(\.log|-state\.json)?$'  # 凭证锁自愈，周期写
    '\\config-cache\.log$'               # 配置缓存日志，周期写
    # 2026-12-27 21:26-21:29 实测补（连续 14 次采样，每 6 秒一次）：
    # boot-console.log 每 ~57 秒写一次（age 8→18→28→38→49→59→8 循环），
    # 另见 bridge-log-pollution.log / ledger-lock-heal.log / cost-meter\ledger.json。
    # 四个都不是回合痕迹 —— 同一时段 sessions\**\session.v4.jsonl.zstd 已静默 10 分钟以上，
    # 闸却因为把它们当回合而连拒 4 轮（每轮等满 180s）。不补就会继续只能靠 -SkipIdleCheck 强杀。
    '\\boot-console\.log$'
    '\\boot-timeline\.log$'
    '\\bridge-log-pollution\.log$'
    '\\ledger-lock-heal(\.log|-state\.json)?$'
    '\\cost-meter\\ledger\.json$'
)
function Test-DshHeartbeat($fullName) {
    foreach ($p in $script:DshHeartbeatPatterns) {
        if ($fullName -match $p) { return $true }
    }
    return $false
}
function Get-DshRecentActivitySec {
    $roots = @('/srv/agent-data\.dsh\storages', '/srv/agent-data\.dsh\sessions', '/srv/agent-data\.dsh\logs')
    $newest = $null
    foreach ($r in $roots) {
        if (-not (Test-Path -LiteralPath $r)) { continue }
        # 审查 fd28229e 建议：先过滤心跳再取最近 1 个。
        # 原写法「先取 20 个再逐个排除」在某目录有 >20 个心跳时会把整目录跳过，
        # 先过滤没有这个上限，也不用 foreach+break。
        $f = Get-ChildItem -Path (Join-Path $r '*') -Recurse -File -Include '*.json','*.jsonl','*.log' -ErrorAction SilentlyContinue |
            Where-Object { -not (Test-DshHeartbeat $_.FullName) } |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($f -and (-not $newest -or $f.LastWriteTime -gt $newest)) { $newest = $f.LastWriteTime }
    }
    if (-not $newest) { return [int]::MaxValue }
    return [int]((Get-Date) - $newest).TotalSeconds
}

# 2026-12-27 21:30 补：只认「回合的铁证」——sessions 下的 session.v4.jsonl.zstd。
# 为什么要单列：她真干活时每个 step / 每次工具调用都往这里面写，几秒一次；
# 而在 qq_wait_for_messages 里等外部消息时，这个文件长时间不动，只有日志和账本心跳在响。
# 实测对照组（同一晚）：
#   · 干活中 21:02:57-21:03:52，zstd 每 5-15 秒一次写入；
#   · 等消息 21:16:44 之后，zstd 静默 10 分钟以上，而 boot-console.log 仍在每 57 秒写。
# 所以「zstd 静默 ≥ DshQuietSec」是区分「等外部」与「真在跑」的可用判据。
function Get-DshSessionQuietSec {
    $root = '/srv/agent-data\.dsh\sessions'
    if (-not (Test-Path -LiteralPath $root)) { return [int]::MaxValue }
    $f = Get-ChildItem -Path (Join-Path $root '*') -Recurse -File -Filter 'session.v4.jsonl.zstd' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $f) { return [int]::MaxValue }
    return [int]((Get-Date) - $f.LastWriteTime).TotalSeconds
}

# 占用者的显示名。/api/status 返回的是 PSCustomObject（属性访问），
# 我们自己造的 @{} 是 Hashtable（索引访问），两种都要认，字段名依次试三个。
function Get-BusyName($item) {
    foreach ($k in @('key', 'sessionKey', 'sessionId')) {
        $v = $null
        if ($item -is [hashtable]) { $v = $item[$k] }
        elseif ($item.PSObject.Properties[$k]) { $v = $item.$k }
        if ($v) { return $v }
    }
    return '?'
}
function Get-BusyNames($busy) {
    if (-not $busy) { return '' }
    return ((@($busy) | ForEach-Object { Get-BusyName $_ }) -join ',')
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
        if ($idle.ok) {
            # busyTurns=0 只说明「桥接没在跑回合」，不说明「她没在干活」。
            # 补第二判据：DSH 侧 60 秒内有写入就当她还在跑。
            $dshAge = Get-DshRecentActivitySec
            if ($dshAge -lt $DshQuietSec) {
                $idle.ok = $false
                $idle.reason = 'dsh-active'
                $idle.busy = @(@{ key = "DSH 侧 $dshAge 秒前有写入" })
                $sawBusy = $true
            } else {
                break
            }
        }
        elseif (@($idle.busy).Count -gt 0) {
            # 2026-12-27 21:30 补：busyTurns 非空 ≠ 不能重启。
            # 现场：私聊 session-25fb1c0a 的回合一直开着，但那是她在 qq_wait_for_messages
            # 里等消息（长轮询 60 秒一轮，turn 不结束）。旧判据只认 busyTurns，
            # 于是连拒 4 轮、每轮等满 180 秒，最后只能 -SkipIdleCheck 强杀——反而更危险。
            # 判据改成：回合的 zstd 已静默 ≥ 2×DshQuietSec（默认 120 秒）= 她在等外部，放行。
            # 她真干活时 zstd 每几秒写一次，不会落到这条分支。
            $sessAge = Get-DshSessionQuietSec
            $waitThreshold = $DshQuietSec * 2
            if ($sessAge -ge $waitThreshold) {
                Write-Host ("      busyTurns 非空，但回合文件已静默 {0}s（≥{1}s）：判为在等外部消息，放行" -f $sessAge, $waitThreshold) -ForegroundColor DarkYellow
                Write-IdleLog ("idlegate: WAITING-EXTERNAL busy=[{0}] sessionQuiet={1}s" -f (Get-BusyNames $idle.busy), $sessAge)
                $idle.ok = $true
                $idle.reason = 'waiting-external'
                break
            }
        }
        if ($idle.unreachable -and -not $sawBusy) { $idle.ok = $true; $idle.reason = 'bridge-unreachable'; break }
        if ($idle.unreachable) { $sawBusy = $true }
        elseif ($idle.busy.Count -gt 0) { $sawBusy = $true }
        if ((Get-Date) -ge $deadlineIdle) { break }
        $names = Get-BusyNames $idle.busy
        if (-not $names) { $names = '（端点暂时不可达，但此前有回合在跑）' }
        Write-Host ("      有回合在跑：[{0}]，等 5s（剩 {1}s）" -f $names, [int]($deadlineIdle - (Get-Date)).TotalSeconds)
        Start-Sleep -Seconds 5
    }
    if (-not $idle.ok) {
        $names = Get-BusyNames $idle.busy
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
    # 2026-12-27 修：原来只认 '未就绪 0'。本机 294 个启用 entry 里恒定有 1 个不就绪
    # （pid 40812 实测「ACTIVE 293 / 共 294 个启用 entry（未就绪 1）」），
    # 于是每次重启都跑满 240s 判「超时未就绪」，而桥接侧 dshReady 其实早就是 true。
    # 现在：未就绪 0 直接过；未就绪 1..3 需要连续两轮 ACTIVE 数不再增长才算稳（防抖），
    # 仍未收口就带警告判就绪，并把那行原文打出来给人看是哪 1 个没起来。
    if ($t -match '未就绪 0') { $verdict = 'ready'; break }
    # 审查 fd28229e 指出的坑：$t 是累计 buffer，[regex]::Match 取的是最早那一行，
    # 每轮 $active 都一样，于是「连续两轮」退化成「出现一次就过」。
    # 必须取最后一条匹配，才是这一轮的真实进度。
    $ms = [regex]::Matches($t, 'ACTIVE (\d+) / 共 (\d+) 个启用 entry[^\n]*未就绪 (\d+)')
    if ($ms.Count -gt 0) {
        $last = $ms[$ms.Count - 1]
        $active = [int]$last.Groups[1].Value
        $pending = [int]$last.Groups[3].Value
        if ($pending -ge 1 -and $pending -le 3) {
            if ($script:lastActive -eq $active) {
                $script:lastActiveHits++
                # 真稳：同一条 ACTIVE 数连续两轮不变，才认为是「稳定停在这一个」
                if ($script:lastActiveHits -ge 2) { $verdict = 'ready-tolerated'; break }
            } else {
                $script:lastActive = $active
                $script:lastActiveHits = 1
            }
        }
    }
    if ($t -match 'boot-timeline disposed|startup failed') { $verdict = 'failed'; break }
}

$t = $buf.ToString()
if ($verdict -eq 'ready' -or $verdict -eq 'ready-tolerated') {
    $line = (($t -split "`n") | Where-Object { $_ -match '未就绪 \d+' } | Select-Object -Last 1)
    if ($verdict -eq 'ready') {
        Write-Host "就绪：$line" -ForegroundColor Green
    } else {
        Write-Host "就绪（带警告）：$line" -ForegroundColor Yellow
        Write-Host "      有 entry 未起来，但不是本次重启引入的；要查就跑 node src/diagnose 或看 boot-timeline.log" -ForegroundColor Yellow
    }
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