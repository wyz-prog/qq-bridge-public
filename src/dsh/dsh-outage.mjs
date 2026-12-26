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
