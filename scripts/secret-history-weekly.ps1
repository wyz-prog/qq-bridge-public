# 全历史密钥周巡检（2026-11-24）。由计划任务 QQBridge-Secret-History-Weekly 调用。
# Node 输出是 UTF-8；不要用 PowerShell 管道接（PS5 会按 GBK 解码成乱码），
# 交给 cmd 直接重定向，字节原样落盘。
$ErrorActionPreference = 'Continue'
Set-Location '/srv/qq-bridge'
$log = '/srv/qq-bridge\state\secret-history-weekly.log'
$ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $log -Value "[$ts] start" -Encoding UTF8
& cmd.exe /c "node scripts\secret-history-scan.mjs >> state\secret-history-weekly.log 2>&1"
$code = $LASTEXITCODE
Add-Content -Path $log -Value "[$ts] end exit=$code" -Encoding UTF8
exit $code
