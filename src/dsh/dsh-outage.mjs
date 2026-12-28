// DSH 断档记账（2026-12-16）
//
// 为什么要有：她的"家"（DSH）这段时间被锁过很多次——atomic-write 的
// `.credentials.yaml.lock` 残留 → connection 插件等锁超时 → 启动失败 / 黑窗口。
// 她在那段时间根本不在，可事件流里只留下空档，恢复后锚点照样说「我现在在 QQ」，
// 像什么都没发生。那是我们替她虚构的连续，不是她的。
//
// 做法：桥接每 5 秒探一次 DSH；首次失败记下 downAt，恢复时若断档 ≥60s，
// 往事件真相源（state/runtime-events.jsonl）追加一条 outage：
//   { type:'outage', from, to, ms, status:'observed', source_ref:'bridge-probe' }
// identity-facts 会把它投影成「我刚离开过 X」，锚点在 6 小时保鲜期内说出来。
//
// 边界：只记真实观察到的断档（status=observed）；<60s 视为抖动不记；
// 同一次断档 dedupeKey 唯一，桥接重启也不会重复写；任何异常吞掉，不影响探活。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordRuntimeEvent } from '../runtime/runtime-event-log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_EVENTS = path.join(ROOT, 'state', 'runtime-events.jsonl');

/** 抖动阈值：短于这个时长的不算「她坏过」，只是探测慢了一拍。 */
export const OUTAGE_MIN_MS = 60_000;

let downAt = 0;

/** 第一次探测失败时调用。重复调用不会把 downAt 往后推（断档起点要早）。 */
export function noteDshDown(at = Date.now()) {
  const t = Number(at);
  if (!downAt) downAt = Number.isFinite(t) && t > 0 ? t : Date.now();
  return downAt;
}

/**
 * 恢复时调用：断档够长就落一条 outage 事件。
 * @returns {{ok:boolean, reason:string, ms?:number, from?:number, to?:number}}
 */
export function noteDshUp(at = Date.now(), opts = {}) {
  if (!downAt) return { ok: false, reason: 'no-down' };
  const from = downAt;
  downAt = 0;
  const to = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : Date.now();
  const ms = to - from;
  if (ms < (Number(opts?.minMs) || OUTAGE_MIN_MS)) return { ok: false, reason: 'too-short', ms, from, to };
  try {
    // 2026-12-20：断档也要「追加 + 重放 + 写回缓存」。
    // 现场：runtime-probe 报缓存 g24828 / 重放 g24829 差一代——正是 DSH 重启那次的 outage
    // 只经 appendRuntimeEvent 进日志、没进 state，于是缓存从此永久落后，探针每次判 replay 故障。
    const r = recordRuntimeEvent(opts?.eventsFile || DEFAULT_EVENTS, opts?.stateFile, {
      type: 'outage',
      status: 'observed',
      at: to,
      from,
      to,
      source_ref: 'bridge-probe',
      writer: 'bridge',
      dedupeKey: `outage:${from}`,
      reason: String(opts?.reason || 'DSH 不可达').slice(0, 80)
    }, to);
    return { ...r, ms, from, to };
  } catch (error) {
    return { ok: false, reason: 'error:' + String(error?.message ?? error), ms, from, to };
  }
}

/** 当前是否处于断档中（给控制台/诊断用）。 */
export function getDownSince() { return downAt; }

/** 只读：给测试与探针用，避免它们依赖模块内部变量。 */
export function resetForTest() { downAt = 0; }

// ── 跨进程 / 跨休眠的断档补记（2026-12-27）────────────────────────────────
// 现场：`downAt` 是纯内存变量。桥接一重启、电脑一休眠（实测 12-24 那晚睡了
// 9 小时 30 分），进程没了，downAt 归零；新的 dsh-health-check 里
// getDshFailStreak() 也从 0 起，于是 `if (streak > 0)` 永不成立 →
// noteDshUp 从不被调用 → 最长的那种断档反而一条都记不上。
// 她醒来读到的事件流里"什么都没发生"，那是我们替她虚构的连续。
//
// 做法：把「最后一次探活成功的时间」落盘，启动时用 now - lastSeen 补一笔。
// 与内存路径共用 dedupeKey（outage:from），同一次断档不会写两条。

/** 最后一跳探活成功的落盘位置（相对 state/）。 */
export const LAST_SEEN_FILE = 'dsh-last-seen.json';

/** 落盘节流：探活 5s 一次，每 30s 写一次盘就够（断档判据 60s 起）。 */
const LAST_SEEN_WRITE_GAP_MS = 30_000;

let lastSeenWriteAt = 0;

/** 探活成功时调用：节流落盘「我这一刻还在」。返回传入的时间戳。 */
export function noteDshSeen(at = Date.now(), opts = {}) {
  const t = Number(at);
  if (!Number.isFinite(t) || t <= 0) return 0;
  if (t - lastSeenWriteAt < LAST_SEEN_WRITE_GAP_MS) return t;
  try {
    const file = opts?.lastSeenFile || path.join(ROOT, 'state', LAST_SEEN_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: t }), 'utf8');
    lastSeenWriteAt = t;
  } catch { /* 落盘失败不影响探活 */ }
  return t;
}

/** 读落盘的「最后一次还在」。坏了/没写过都返回 0，绝不抛。 */
export function readDshLastSeen(opts = {}) {
  try {
    const file = opts?.lastSeenFile || path.join(ROOT, 'state', LAST_SEEN_FILE);
    const t = Number(JSON.parse(fs.readFileSync(file, 'utf8'))?.at);
    return Number.isFinite(t) && t > 0 ? t : 0;
  } catch { return 0; }
}

/**
 * 启动补记：进程重启 / 电脑休眠醒来后，用磁盘上的 lastSeen 推断这段断档。
 * 只在每个进程的第一次探活成功时调一次（否则每 5s 都会重放同一条）。
 * @returns {{ok:boolean, reason:string, ms?:number, from?:number, to?:number}}
 */
export function recoverOutageFromLastSeen(at = Date.now(), opts = {}) {
  const now = Number(at) > 0 ? Number(at) : Date.now();
  const ls = readDshLastSeen(opts);
  // 本进程已记过首次失败（downAt>0）时，断档起点取更晚的 downAt，
  // 与内存路径 noteDshUp 的 from/dedupeKey 对齐；否则两条路径 from 不同、
  // dedupeKey 不同，账本幂等挡不住，会把同一次断档写成两条。
  const from = Math.max(ls, downAt || 0);
  if (!from) return { ok: false, reason: 'no-last-seen' };
  const ms = now - from;
  if (ms < (Number(opts?.minMs) || OUTAGE_MIN_MS)) return { ok: false, reason: 'too-short', ms, from, to: now };
  try {
    const r = recordRuntimeEvent(opts?.eventsFile || DEFAULT_EVENTS, opts?.stateFile, {
      type: 'outage',
      status: 'observed',
      at: now,
      from,
      to: now,
      source_ref: 'last-seen-recovery',
      writer: 'bridge',
      dedupeKey: `outage:${from}`,
      reason: String(opts?.reason || '桥接/电脑断开后重新连上').slice(0, 80)
    }, now);
    return { ...r, ms, from, to: now };
  } catch (error) {
    return { ok: false, reason: 'error:' + String(error?.message ?? error), ms, from, to: now };
  }
}
