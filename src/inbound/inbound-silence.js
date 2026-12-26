// 入站静默看门狗：QQ 消息事件没推过来时，靠历史把话捞回来。
//
// 为什么要有它（2026-12-25 查实）：
//   02:31:45 老大发「我睡家了，你也早点睡」，桥接日志里一条入站事件都没有；
//   02:33:21 才由「上线补历史」从 QQ 历史里补回 1 条，她 02:33:35 才回。
//   中间的 110 秒不是她慢，是**消息压根没进桥接**：SnowLuma 的 hook 进程
//   （02:29:59 login detected、pipe connected）之后再没吐过一条消息事件。
//   现有补历史只在三种时机跑：开机上线、检测到进程被挂起、观测到账号上线。
//   桥接一直活着、hook 悄悄哑掉，就谁都不去取——这是「发了不回」的机制本身。
//
// 本模块只做两件事：
//   ① 入站处理里盖一个时间戳（state/last-inbound.json）
//   ② 心跳里判断「静默太久了、该主动补一次历史」
// 阈值取舍：静默 >3 分钟 + 距上次主动补 >2 分钟。catchUpLostHistory 自带 60s 节流、
// 运行中互斥、水位去重，所以这里多喊几次最多是多查一次历史，不会重复灌消息。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJsonSync } from '../atomic-write-sync.js';

export const QUIET_MS = 180_000;   // 静默多久算「可能哑了」
export const GAP_MS = 120_000;     // 两次主动补之间至少隔多久

export function defaultStateDir() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'state');
}

function fileOf(dir) {
  return path.join(dir || defaultStateDir(), 'last-inbound.json');
}

// 入站消息落地时调用。写盘失败一律吞掉：看门狗坏了不能让入站跟着坏。
export function recordInbound(key, at = Date.now(), dir) {
  try {
    atomicWriteJsonSync(fileOf(dir), { at, key: String(key || '') });
  } catch { /* 取证失败不影响入站 */ }
}

export function readLastInbound(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
    const at = Number(raw?.at);
    if (!Number.isFinite(at) || at <= 0) return null;
    // 时钟回拨保护：比现在还晚的时间戳当没见过（否则看门狗永远不触发）
    if (at > Date.now() + 60_000) return null;
    return { at, key: String(raw?.key || '') };
  } catch {
    return null;
  }
}

/**
 * 判定这一跳要不要主动补历史。
 * 纯函数，不碰文件不碰网络，方便单测。
 * @returns {{due: boolean, reason: string, quietMs: number}}
 */
export function decideSilenceCatchup({
  now, lastInboundAt, lastAttemptAt = 0, quietMs = QUIET_MS, gapMs = GAP_MS,
} = {}) {
  const t = Number(now) || 0;
  const last = Number(lastInboundAt) || 0;
  if (!last) {
    // 从来没有入站记录（刚开机/刚启用）：交给开机那次补历史，这里不抢活。
    return { due: false, reason: '无入站基准', quietMs: 0 };
  }
  const quiet = t - last;
  if (quiet < quietMs) return { due: false, reason: '最近有消息', quietMs: Math.max(0, quiet) };
  const sinceAttempt = t - (Number(lastAttemptAt) || 0);
  if (sinceAttempt < gapMs) return { due: false, reason: '刚补过，等下一跳', quietMs: quiet };
  return { due: true, reason: `静默 ${Math.round(quiet / 1000)}s`, quietMs: quiet };
}
