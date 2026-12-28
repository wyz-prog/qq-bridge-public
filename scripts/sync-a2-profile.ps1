# sync-a2-profile.ps1 — 把主账号（当前用户）的工具链配置与应用偏好同步给 A2 账户（DSH-Away）。
#
# 为什么需要：自主动作以 DSH-Away 身份跑，它读不到主账号的 .gitconfig/.condarc，
# git / conda 一跑就是另一套默认配置。这里只同步**非敏感**的那部分：
#   · 工具链：.gitconfig / .condarc / .npmrc（落进它的用户目录，必需）
#   · 环境变量 / 外观：best-effort。实测 CreateProcessWithLogonW 没加载它的用户配置单元
#     （USERPROFILE 仍是 /home/user 写不进去，脚本会如实记 warnings；
#     而 PATH 之类的环境本来就由桥接进程继承，node/git 在 A2 进程里已可见，不需要再写注册表。
# 密钥类（名字含 key/token/secret/pass/cred/proxy）一律跳过，并在输出里列出来——
# 要授权就让他走控制台的「权限申请」，不在这里整包复制。
#
# 用法： powershell -File scripts/sync-a2-profile.ps1 [-CredentialPath <json>] [-DryRun]
param(
  [string]$CredentialPath = "$env:USERPROFILE\.qq-bridge-secrets\a2-credential.json",
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Write-Step($msg) { Write-Host "[sync] $msg" }

# 1) 收集配置（在主账号上下文读，随后交给 DSH-Away 子进程写）
$files = @()
foreach ($name in @('.gitconfig', '.condarc', '.npmrc')) {
  $p = Join-Path $env:USERPROFILE $name
  if (Test-Path -LiteralPath $p) {
    $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($p))
    $files += @{ name = $name; b64 = $b64 }
    Write-Step "收集文件：$name（$((Get-Item $p).Length) 字节）"
  }
}

$skipped = @()
$envList = @()
$userEnv = [Environment]::GetEnvironmentVariables('User')
foreach ($k in $userEnv.Keys) {
  if ($k -match '(?i)(key|token|secret|passw|credential|proxy)') { $skipped += $k; continue }
  if ($k -ieq 'Path') { continue }
  $v = [string]$userEnv[$k]
  if ($v.Length -gt 8000) { $skipped += "$k(too-long)"; continue }
  $envList += @{ name = $k; value = $v }
}
$machinePath = [string][Environment]::GetEnvironmentVariable('Path', 'Machine')
$userPath = [string][Environment]::GetEnvironmentVariable('Path', 'User')
$mergedPath = (($machinePath.TrimEnd(';') + ';' + $userPath.TrimStart(';')) -replace ';;+', ';')
if ($mergedPath) { $envList += @{ name = 'Path'; value = $mergedPath } }
Write-Step "收集环境变量：$($envList.Count) 条；跳过敏感/超长：$($skipped -join ', ')"

# 外观：壁纸若在用户目录，复制到公共图片（DSH-Away 可读）；否则直接复用系统路径。
$desk = Get-ItemProperty 'HKCU:\Control Panel\Desktop' -ErrorAction SilentlyContinue
$wp = [string]$desk.Wallpaper
$wpStyle = [string]$desk.WallpaperStyle
$wpTile = [string]$desk.TileWallpaper
$appearance = $null
if ($wp -and (Test-Path -LiteralPath $wp)) {
  $usePath = $wp
  if (-not ($wp -match '^[A-Za-z]:\\Windows\\' -or $wp -match '^/home/user\\')) {
    $ext = [IO.Path]::GetExtension($wp)
    $dst = Join-Path '/home/user\Pictures' ("a2-wallpaper" + $ext)
    Copy-Item -LiteralPath $wp -Destination $dst -Force
    $usePath = $dst
    Write-Step "壁纸已复制到公共图片：$dst"
  }
  $pers = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue
  $appearance = @{
    wallpaper = $usePath
    wallpaperStyle = if ($wpStyle) { $wpStyle } else { '10' }
    tileWallpaper = if ($wpTile) { $wpTile } else { '0' }
    appsUseLightTheme = if ($null -ne $pers.AppsUseLightTheme) { [int]$pers.AppsUseLightTheme } else { 1 }
    systemUsesLightTheme = if ($null -ne $pers.SystemUsesLightTheme) { [int]$pers.SystemUsesLightTheme } else { 1 }
  }
  Write-Step "收集外观：壁纸 + 主题（深浅 $(if ($appearance.appsUseLightTheme -eq 1) { '浅色' } else { '深色' })）"
}

$payload = @{ files = $files; env = $envList; appearance = $appearance } | ConvertTo-Json -Depth 6 -Compress
if ([Text.Encoding]::UTF8.GetByteCount($payload) -gt 30000) {
  throw "同步负载过大（$([Text.Encoding]::UTF8.GetByteCount($payload)) 字节），超过环境变量通道上限"
}

if ($DryRun) {
  Write-Host "[sync] DryRun：将同步 $($files.Count) 个文件、$($envList.Count) 条环境变量、外观=$([bool]$appearance)"
  Write-Host "[sync] 跳过：$($skipped -join ', ')"
  exit 0
}

# 2) 以 DSH-Away 身份落盘（它写自己的 HKCU 与用户目录，不需要管理员）
$cred = Get-Content -LiteralPath $CredentialPath -Raw | ConvertFrom-Json
$account = ([string]$cred.account).Trim().TrimStart('.\')
$password = [string]$cred.password
if (-not $account -or -not $password) { throw "凭据文件缺少 account / password：$CredentialPath" }

# 子进程带的是父进程的环境块，$env:USERPROFILE 仍指向主账号；这里从注册表取 A2 的真实配置目录。
$prof = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\*' -ErrorAction SilentlyContinue |
  Where-Object { $_.ProfileImagePath -and ((Split-Path -Leaf $_.ProfileImagePath) -ieq $account) } |
  Select-Object -First 1
$a2Profile = if ($prof -and $prof.ProfileImagePath) { [string]$prof.ProfileImagePath } else { "/home/user" }
Write-Step "A2 配置目录：$a2Profile"
$payloadObj = $payload | ConvertFrom-Json
$payloadObj | Add-Member -NotePropertyName profileDir -NotePropertyValue $a2Profile -Force
$payload = $payloadObj | ConvertTo-Json -Depth 6 -Compress

$child = @'
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$j = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:A2_PROFILE_DATA)) | ConvertFrom-Json
$applied = @()
$profileDir = [string]$j.profileDir
if (-not $profileDir) { throw '缺少 profileDir（父进程没传 A2 配置目录）' }
foreach ($f in @($j.files)) {
  if (-not $f) { continue }
  $t = Join-Path $profileDir ([string]$f.name)
  [IO.File]::WriteAllBytes($t, [Convert]::FromBase64String([string]$f.b64))
  $applied += ('file:' + $f.name)
}
# 环境变量与外观都是 best-effort：CreateProcessWithLogonW 没有加载用户配置单元时
# HKCU 是只读的 Default，写不进去就如实记一笔，不影响文件同步的结果。
$warnings = @()
foreach ($e in @($j.env)) {
  if (-not $e) { continue }
  try {
    [Environment]::SetEnvironmentVariable([string]$e.name, [string]$e.value, 'User')
    $applied += ('env:' + $e.name)
  } catch {
    $warnings += ('env-denied:' + $e.name)
    break
  }
}
if ($j.appearance) {
  try {
    Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name Wallpaper -Value ([string]$j.appearance.wallpaper)
    Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name WallpaperStyle -Value ([string]$j.appearance.wallpaperStyle)
    Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name TileWallpaper -Value ([string]$j.appearance.tileWallpaper)
    $pKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
    if (-not (Test-Path $pKey)) { New-Item -Path $pKey -Force | Out-Null }
    Set-ItemProperty $pKey -Name AppsUseLightTheme -Type DWord -Value ([int]$j.appearance.appsUseLightTheme)
    Set-ItemProperty $pKey -Name SystemUsesLightTheme -Type DWord -Value ([int]$j.appearance.systemUsesLightTheme)
    $applied += 'appearance'
  } catch {
    $warnings += ('appearance-denied:' + $_.Exception.GetBaseException().Message)
  }
}
$receipt = @{ at = (Get-Date).ToString('o'); whoami = (whoami); applied = $applied; warnings = $warnings }
$outDir = '/home/user\DSH-Playground'
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$out = Join-Path $outDir ('profile-sync-' + [DateTimeOffset]::Now.ToUnixTimeMilliseconds() + '.json')
[IO.File]::WriteAllText($out, ($receipt | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
@{ ok = $true; applied = $applied.Count; warnings = $warnings.Count; skippedSensitive = $env:A2_SKIPPED; receipt = $out } | ConvertTo-Json -Compress
'@

$scriptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($child))
$payloadB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:A2_SCRIPT)); Invoke-Expression $s"'
$psi.UserName = $account
$psi.Password = (ConvertTo-SecureString $password -AsPlainText -Force)
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true
# 工作目录必须放在两个账号都能进的地方；用当前目录会报「directory name is invalid」。
$psi.WorkingDirectory = '/home/user\DSH-Playground'
$psi.EnvironmentVariables['A2_SCRIPT'] = $scriptB64
$psi.EnvironmentVariables['A2_PROFILE_DATA'] = $payloadB64
$psi.EnvironmentVariables['A2_SKIPPED'] = ($skipped -join ',')

$proc = [System.Diagnostics.Process]::Start($psi)
$stdout = $proc.StandardOutput.ReadToEnd()
$stderr = $proc.StandardError.ReadToEnd()
$proc.WaitForExit()

if ($proc.ExitCode -ne 0) {
  Write-Host "[sync] 失败（exit=$($proc.ExitCode)）：$($stderr.Trim())"
  exit 1
}
$line = ($stdout -split "`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1)
Write-Host "[sync] 完成：$line"
Write-Host "[sync] 敏感项未同步（要授权请走控制台权限申请）：$($skipped -join ', ')"
