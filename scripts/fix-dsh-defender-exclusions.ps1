# 给 DSH 启动加 Defender 排除项（需要管理员权限）
#
# 为什么：实测本机 profile 下 1500 个 js 文件「冷读」要 23.5 秒（15.65ms/文件、2.5MB/s），
# 热读只要 3.5 秒（2.30ms/文件）。Defender 实时+按访问+行为+IOAV 全开，
# 每次 open 都要过 MsMpEng 扫描 —— 这就是 DSH 启动「白很久」的主体开销。
#
# 用法：右键「以管理员身份运行 PowerShell」，然后执行本文件。
#   或：Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File "/srv/qq-bridge\scripts\fix-dsh-defender-exclusions.ps1"'
#
# 回滚：文件末尾有 Remove 命令，复制执行即可撤掉全部排除项。

$ErrorActionPreference = 'Stop'

# -Yes 静默：跳过交互确认（提权后的窗口自动带上，避免二次提问）
$SkipConfirm = $args -contains '-Yes'

# 必须管理员；不是管理员就自动弹 UAC 提权重启自己
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "[i] 当前非管理员，正在请求提权（会弹 UAC，请点「是」）..." -ForegroundColor Yellow
    try {
        $self = $PSCommandPath
        $p = Start-Process -FilePath 'powershell.exe' `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', "`"$self`"", '-Yes') `
            -Verb RunAs -PassThru
        Write-Host "[i] 已拉起提权窗口（PID $($p.Id)）。本窗口你可以关掉。" -ForegroundColor Green
    } catch {
        Write-Host "[X] 提权被取消或失败：$($_.Exception.Message)" -ForegroundColor Red
        Write-Host "    请手动：右键 PowerShell -> 以管理员身份运行，再执行本文件。" -ForegroundColor Red
    }
    exit 0
}

# 要排除的路径：DSH 程序本体 + profile（插件都在这）+ 日志
$paths = @(
    '/srv/DSH-Desktop',
    (Join-Path $env:USERPROFILE '.dsh'),
    '/srv/agent-data\.dsh',
    '/srv/qq-bridge'
)

Write-Host "=== 当前排除项 ===" -ForegroundColor Cyan
$before = (Get-MpPreference).ExclusionPath
if ($before) { $before | ForEach-Object { Write-Host "  $_" } } else { Write-Host "  (无)" }

Write-Host ""
Write-Host "=== 将添加以下排除 ===" -ForegroundColor Cyan
foreach ($p in $paths) {
    $exists = Test-Path $p
    $mark = if ($exists) { '存在' } else { '不存在(跳过)' }
    Write-Host "  $p  [$mark]"
}

Write-Host ""
if ($SkipConfirm) {
    Write-Host "[i] -Yes 模式：跳过确认，直接添加。" -ForegroundColor Cyan
} else {
    $ans = Read-Host "确认添加？(y/N)"
    if ($ans -ne 'y' -and $ans -ne 'Y') {
        Write-Host "已取消，未做任何修改。" -ForegroundColor Yellow
        exit 0
    }
}

$added = @()
foreach ($p in $paths) {
    if (Test-Path $p) {
        Add-MpPreference -ExclusionPath $p -ErrorAction Stop
        $added += $p
        Write-Host "  [+] 已排除 $p" -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "=== 添加后的排除项 ===" -ForegroundColor Cyan
(Get-MpPreference).ExclusionPath | ForEach-Object { Write-Host "  $_" }

Write-Host ""
Write-Host "=== 验证：重测冷读速度 ===" -ForegroundColor Cyan
Write-Host "请在另一个窗口跑：" -ForegroundColor Gray
Write-Host '  node /srv/qq-bridge\scripts\probe-dsh-boot.mjs' -ForegroundColor Gray
Write-Host ""
Write-Host "如果单文件耗时从 ~15ms 掉到 ~2ms 以内，说明 Definder 扫描就是主因。" -ForegroundColor Gray
Write-Host ""
Write-Host "=== 回滚命令（复制执行即可撤销）===" -ForegroundColor Yellow
foreach ($p in $added) {
    Write-Host "Remove-MpPreference -ExclusionPath '$p'" -ForegroundColor Yellow
}
