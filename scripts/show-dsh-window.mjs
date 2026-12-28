#!/usr/bin/env node
/**
 * DSH 窗口唤出器（2026-11-19）
 *
 * 症状：DSH（Electron）启动后主窗口对象存在（Chrome_WidgetWin_1，尺寸正常），
 * 但 IsWindowVisible=False。用户双击桌面图标只会命中单实例锁 → 去激活一个看不见
 * 的窗口，表现就是「窗口拉不起来」。实测与启动方式无关（explorer / WMI / spawn 都一样）。
 *
 * 为什么不在 DSH 侧修：窗口逻辑在 app.asar（209MB 打包体）里，改它要解包重打包，
 * 风险和成本都远高于在外部补一个"启动后把窗口叫出来"的巡检。
 *
 * 判据刻意保守：只处理「窗口隐藏 且 进程启动未超过 grace」的实例。
 * 超过宽限期仍隐藏的，视为用户主动最小化到托盘，不打扰。
 *
 * 用法：node scripts/show-dsh-window.mjs [--force] [--json]
 *   --force  忽略宽限期，无条件唤出
 * 退出码：0 = 成功（含"无需处理"）；1 = 执行失败。
 */
import { execFileSync } from 'node:child_process';
import { EXE } from './lib-exe.mjs';

const GRACE_MS = 5 * 60 * 1000; // 启动后 5 分钟内窗口仍隐藏 ⇒ 判定为启动流程漏了 show

const PS_TEMPLATE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;
public class DshWin {
  public delegate bool Proc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Proc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
}
'@
$procs = @(Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)
if ($procs.Count -eq 0) { '{"found":false}'; exit 0 }
$pids = @($procs | ForEach-Object { $_.Id })
$started = ($procs | Sort-Object StartTime | Select-Object -First 1).StartTime
$ageMs = [int]((Get-Date) - $started).TotalMilliseconds

$target = [IntPtr]::Zero
$visible = $false
$bestArea = 0
$cb = [DshWin+Proc]{ param($h,$l)
  $q = 0
  [void][DshWin]::GetWindowThreadProcessId($h, [ref]$q)
  if ($pids -contains [int]$q) {
    $cls = New-Object Text.StringBuilder 256
    [void][DshWin]::GetClassNameW($h, $cls, 256)
    if ($cls.ToString().StartsWith('Chrome_WidgetWin')) {
      $r = New-Object DshWin+RECT
      [void][DshWin]::GetWindowRect($h, [ref]$r)
      $w = $r.R - $r.L
      $hh = $r.B - $r.T
      $area = $w * $hh
      if ($w -gt 600 -and $hh -gt 400 -and $area -gt $script:bestArea) {
        $script:bestArea = $area
        $script:target = $h
        $script:visible = [DshWin]::IsWindowVisible($h)
      }
    }
  }
  return $true
}
[void][DshWin]::EnumWindows($cb, [IntPtr]::Zero)

if ($target -eq [IntPtr]::Zero) { "{""found"":true,""window"":false,""ageMs"":$ageMs}"; exit 0 }
if ($visible) { "{""found"":true,""window"":true,""visible"":true,""ageMs"":$ageMs}"; exit 0 }
if ($ageMs -gt __GRACE__) { "{""found"":true,""window"":true,""visible"":false,""skipped"":true,""ageMs"":$ageMs}"; exit 0 }
[void][DshWin]::ShowWindow($target, 9)
[void][DshWin]::ShowWindow($target, 5)
[void][DshWin]::SetForegroundWindow($target)
Start-Sleep -Milliseconds 250
$now = [DshWin]::IsWindowVisible($target)
if ($now) { "{""found"":true,""window"":true,""visible"":true,""shown"":true,""ageMs"":$ageMs}" }
else { "{""found"":true,""window"":true,""visible"":false,""shown"":false,""ageMs"":$ageMs}" }
`;

const force = process.argv.includes('--force');
const grace = force ? 0 : GRACE_MS;

let out = '';
try {
  out = execFileSync(EXE('powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    PS_TEMPLATE.replace('__GRACE__', String(grace)),
  ], { encoding: 'utf8', timeout: 25000, windowsHide: true }).trim();
} catch (error) {
  console.error(`[show-dsh-window] 调用失败：${error?.message ?? error}`);
  process.exit(1);
}

const line = out.split(/\r?\n/).filter(Boolean).pop() ?? '';
let result;
try {
  result = JSON.parse(line);
} catch {
  console.error(`[show-dsh-window] 无法解析输出：${line.slice(0, 200)}`);
  process.exit(1);
}

console.log(JSON.stringify(result));
process.exit(0);
