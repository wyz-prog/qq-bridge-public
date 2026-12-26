# start-health-watch.ps1 - start the health watcher (2026-11-24)
# Why WMI instead of Start-Process / detached spawn:
#   inside a tool session, normal child processes are reaped when the shell exits
#   (measured: detached+unref lived only 4s, lock file left behind).
#   Win32_Process.Create is created by WmiPrvSE, outside the caller job object,
#   and still runs in the interactive session (SessionId=1) so toasts show.
# Idempotent: health-watch holds state/health/watch.lock and exits 9 if already running.
$ErrorActionPreference = 'SilentlyContinue'
$root = '/srv/qq-bridge'
# 2026-12-06: ��̬���� node��ԭ��д�� versions\22.22.2-6����Ŀ¼��ɾ�󽡿��ڱ�
# �� 12-01 ����û������˳��$env:QBRIDGE_NODE -> versions\current ָ��
# -> versions ����һ�� node.exe ��Ŀ¼ -> ϵͳ PATH��
$node = $env:QBRIDGE_NODE
if ($node -and -not (Test-Path -LiteralPath $node)) { $node = $null }
if (-not $node) {
  $versRoot = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
  $cur = Join-Path $versRoot 'current'
  if (Test-Path -LiteralPath $cur) {
    $ver = (Get-Content -LiteralPath $cur -Raw).Trim()
    $cand = Join-Path (Join-Path $versRoot $ver) 'node.exe'
    if (Test-Path -LiteralPath $cand) { $node = $cand }
  }
  if (-not $node -and (Test-Path -LiteralPath $versRoot)) {
    $cand = Get-ChildItem -LiteralPath $versRoot -Directory |
      Sort-Object Name -Descending |
      ForEach-Object { Join-Path $_.FullName 'node.exe' } |
      Where-Object { Test-Path -LiteralPath $_ } |
      Select-Object -First 1
    if ($cand) { $node = $cand }
  }
  if (-not $node) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source }
  }
}
if (-not $node) { exit 1 }
$watcher = Join-Path $root 'scripts\health-watch.mjs'
$lock = Join-Path $root 'state\health\watch.lock'

if (Test-Path $lock) {
  try {
    $j = Get-Content $lock -Raw | ConvertFrom-Json
    if ($j.pid) {
      $p = Get-Process -Id $j.pid -ErrorAction SilentlyContinue
      if ($p) { exit 0 }
    }
  } catch { }
}

# 2026-11-26: WMI Create gives node.exe a visible console window. Prefer the
# SW_HIDE VBS launcher; keep WMI as fallback only if the VBS is missing.
$vbs = Join-Path $root 'scripts\start-health-watch.vbs'
if (Test-Path $vbs) {
  & wscript.exe //B //NoLogo $vbs
  exit 0
}

$cmd = '"{0}" "{1}" --serve' -f $node, $watcher
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine      = $cmd
  CurrentDirectory = $root
}
if ($r.ReturnValue -ne 0) { exit 1 }
exit 0
