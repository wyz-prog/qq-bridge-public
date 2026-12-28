#!/usr/bin/env node
/**
 * lib-session-id.mjs —— 认出「哪一次会话在干活」的稳定标识。
 *
 * 为什么需要它：`state/own-commits.jsonl` 是全仓共用的账本，多个会话都会往里写。
 * 回执从账本里挑「我这一笔」时只能按时间窗取**最新一条**，于是别人刚提交完，我读回执
 * 就会把别人的号报成「我这一笔」——2026-12-23 16:53 实测：回执报 `553a35a`，
 * 而那笔是别的会话的 owner-todo 测试修复，我这一笔 `1e453b65` 压根没进账本（提交进程被超时打断）。
 *
 * === 2026-12-26 重大修正：旧判据认错了「会话」 ===
 * 旧判据是「沿父进程链取第一个既不是 shell、也不是 node 的祖先」，注释当时断言
 * 「桌面端会话都挂在同一个宿主进程下……同一会话内稳定、不同会话不同」。
 * **后半句是错的。** 实测父链：
 *   55564 pwsh.exe
 *   30956 Doubao.exe --type=utility --utility-sub-type=agent_infra.mojom.AgentInfraProcess
 *   57696 Doubao.exe --start_time=...
 * 第一个非 shell/node 祖先是 30956，它是**所有对话共享的 AgentInfraProcess**，不是对话。
 * 后果：两个不同对话拿到同一个 sid。实测证据（state/own-commits.jsonl）：
 *   75affd8a … "sid":"30956"   ← 对话甲提交「每轮耗时落账 turn-latency」
 *   b904952e … "sid":"30956"   ← 对话乙提交「sentMs 抽成可测纯函数」
 * 两笔相隔 12 分钟、来自两个对话，sid 相同 → 两个对话都认为同一条审查建议归属自己，
 * 各自独立造了一份同名同函数同注释的实现。同一个错误还把任务租约、
 * config-guard 的「这是谁的改动」判断一起带偏。
 *
 * 现在的判据，两级：
 *   ① 对话级（首选）：环境变量 MCP_VM_CONVERSATION_ID —— 每个对话各有一个值，
 *      与 workspace 路径里的 sessions\<id> 一致。返回 sid = "conv:<id>"。
 *   ② 宿主级（退回）：确实拿不到对话 ID 时，仍走父链取宿主进程。返回 sid = "host:<pid>"。
 * 前缀不能省：新旧两种粒度写进同一个账本，不加前缀会把「宿主」误当成「对话」，
 * 正是这次要修的那个错。
 *
 * 不做旧记录兼容（2026-12-26 决定）：账本里 30956 这种旧 sid 是宿主级，若让每个
 * conv:* 会话都去匹配它，两个对话会再次互相抢同一条无主建议——等于把刚修的病换个地方。
 * 旧提交的建议按「无主」处理，交给 suggestion-gate 已有的「触达即负责」机制
 * （改到哪个文件就清那个文件上的历史建议）兜底。
 *
 * 拿不到就返回空串：调用方必须按「认不出」处理（宁可说认不出，也不认错别人的）。
 */
import { spawnSync } from 'node:child_process';

/** 这些进程只是「执行通道」，不是会话身份 */
const CHANNEL = /^(node|powershell|pwsh|cmd|bash|sh|conhost|openconsole|winpty-agent|wsl|wslhost)\.exe$/i;

/** 对话级 ID 的环境变量名（豆包桌面端注入，随对话不同） */
const CONV_ENV = 'MCP_VM_CONVERSATION_ID';

/**
 * 同步取当前会话标识。
 * @param {{ powershell?: string, needHost?: boolean }} [opts]
 *   needHost  强制把宿主级也查出来（要 spawn 一次 PowerShell，约几百毫秒）；
 *             默认只在没有对话 ID、需要退回宿主级时才查
 * @returns {{ sid: string, host: string, chain: Array<{id:number,name:string}>, kind: 'conversation'|'host'|'unknown', hostSid: string }}
 *   sid      本会话标识；对话级 "conv:<conversationId>"，宿主级 "host:<pid>"，认不出为空串
 *   hostSid  宿主级 ID（"host:<pid>"）；默认路径下只有真去查了父链才有值，否则空串
 *   kind     标识粒度，调用方可据此决定严格程度
 */
export function sessionIdSync({ powershell = 'powershell.exe', needHost = false } = {}) {
  // ① 对话级首选。命中就直接返回，不进父链 ——
  // 查父链要 spawn 一次 PowerShell（实测几百毫秒），而 suggestion-gate / commit-own
  // 每次提交都会调本函数，有对话 ID 时白跑这一趟是纯浪费
  // （审查建议 e08fa65 就是点这个：先读 CONV_ENV，拿不到再走父链）。
  const conv = String(process.env[CONV_ENV] || '').trim();
  if (conv && !needHost) {
    return { sid: `conv:${conv}`, host: '', chain: [], kind: 'conversation', hostSid: '' };
  }

  // ② 走父链：要么是退回宿主级，要么是调用方明确要宿主信息（排查用）
  const chain = readParentChain(powershell);
  let hostName = '';
  let hostSid = '';
  for (const p of chain) {
    const name = String(p?.name || '');
    if (!name || CHANNEL.test(name)) continue;
    hostName = name;
    hostSid = `host:${p.id}`;
    break;
  }

  if (conv) {
    return { sid: `conv:${conv}`, host: hostName, chain, kind: 'conversation', hostSid };
  }
  if (hostSid) return { sid: hostSid, host: hostName, chain, kind: 'host', hostSid };

  return { sid: '', host: '', chain, kind: 'unknown', hostSid: '' };
}

/** 沿父进程链往上最多 8 层（拿不到返回空数组，不抛） */
function readParentChain(powershell) {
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
  try {
    const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    if (r.status !== 0) return [];
    const raw = String(r.stdout || '').trim();
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [arr];
  } catch {
    return [];
  }
}

/* CLI：直接跑一次看认到谁，排查「回执认错号」时用 */
const isMain = import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`;
if (isMain) {
  // CLI 是排查用的，宿主要看全：强制把父链也查出来
  const r = sessionIdSync({ needHost: true });
  console.log(JSON.stringify({ ...r, chain: r.chain.map((p) => `${p.id} ${p.name}`) }, null, 2));
  process.exit(r.sid ? 0 : 2);
}
