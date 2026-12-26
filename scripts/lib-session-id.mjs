#!/usr/bin/env node
/**
 * lib-session-id.mjs —— 认出「哪一次会话在干活」的稳定标识。
 *
 * 为什么需要它：`state/own-commits.jsonl` 是全仓共用的账本，多个会话都会往里写。
 * 回执从账本里挑「我这一笔」时只能按时间窗取**最新一条**，于是别人刚提交完，我读回执
 * 就会把别人的号报成「我这一笔」——2026-12-23 16:53 实测：回执报 `553a35a`，
 * 而那笔是别的会话的 owner-todo 测试修复，我这一笔 `1e453b65` 压根没进账本（提交进程被超时打断）。
 *
 * 判据：沿父进程链往上走，取第一个「既不是 shell、也不是 node 运行时」的祖先。
 * 桌面端会话都挂在同一个宿主进程下（现场是 `Doubao.exe` pid 14768），
 * 同一会话内稳定、不同会话不同 —— 比时间窗靠谱，也不需要改协议。
 *
 * 拿不到就返回空串：调用方必须按「认不出」处理（宁可说认不出，也不认错别人的）。
 */
import { spawnSync } from 'node:child_process';

/** 这些进程只是「执行通道」，不是会话身份 */
const CHANNEL = /^(node|powershell|pwsh|cmd|bash|sh|conhost|openconsole|winpty-agent|wsl|wslhost)\.exe$/i;

/**
 * 同步取当前会话标识。返回 { sid, host, chain }；取不到时 sid 为空串。
 * @param {{ powershell?: string }} [opts]
 */
export function sessionIdSync({ powershell = 'powershell.exe' } = {}) {
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    '$out = @()',
    '$cur = $PID',
    'for ($i = 0; $i -lt 8; $i++) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$cur"',
    '  if (-not $p) { break }',
    '  $out += [pscustomobject]@{ id = $p.ProcessId; name = $p.Name }',
    '  $cur = $p.ParentProcessId',
    '  if (-not $cur -or $cur -eq 0) { break }',
    '}',
    'ConvertTo-Json -InputObject @($out) -Compress -Depth 3',
  ].join('; ');
  let chain = [];
  try {
    const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    if (r.status !== 0) return { sid: '', host: '', chain: [] };
    const raw = String(r.stdout || '').trim();
    if (!raw) return { sid: '', host: '', chain: [] };
    const arr = JSON.parse(raw);
    chain = Array.isArray(arr) ? arr : [arr];
  } catch {
    return { sid: '', host: '', chain: [] };
  }
  for (const p of chain) {
    const name = String(p?.name || '');
    if (!name || CHANNEL.test(name)) continue;
    return { sid: String(p.id), host: name, chain };
  }
  return { sid: '', host: '', chain };
}

/* CLI：直接跑一次看认到谁，排查「回执认错号」时用 */
const isMain = import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`;
if (isMain) {
  const r = sessionIdSync();
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.sid ? 0 : 2);
}
