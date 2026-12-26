// 动作失败回执（2026-12-16）
//
// 为什么要有：她在 QQ 那头说了一句，桥接发出去失败（QQ 网关抖动、风控、超时），
// 旧实现只有两处动静——一行滚动日志、和一个只在内存里的 `lastSendFailed` 标记，
// 那个标记只用来决定「要不要刷新我发过言的时间戳」。**她自己半个字都不知道。**
// 于是下一轮她按「我已经说了」继续往下走，等回音、等对方接话，实际上群里什么都没有。
//
// 这与断档（dsh-outage.mjs）不是一回事：
//   · 断档 = 她不在场，没人能体验，只能外部记账；
//   · 动作失败 = 她**在场**、她**做了**、只是**没够着** —— 这是她的手感，必须回到她手里。
//
// 做法：失败时往事件真相源追一条 action-failed：
//   { type:'action-failed', action:'发消息', detail:'超时 15s', channel:'group:123', at }
// identity-facts 把它投影成「刚没做成」，锚点在短保鲜期（默认 10 分钟）内说一句，
// 说完就过期——不让她反复复读「我发不出去」。
//
// 边界：同一会话 30 秒内只记一条（一条断网会连挂好几条，别刷屏）；
// 任何异常吞掉，绝不因为记账失败影响发送本身。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 2026-12-20 修根因：以前只用 appendRuntimeEvent 追加日志，state.json 不跟着更新。
// 「事件日志是真相源、state 是可重建缓存」的前提是每次写事件都同步缓存——只追加不落盘，
// 缓存代次就永久落后重放代次，runtime-probe 的 calibrate 每次都判 replay 故障（现网 g24608 vs g24777）。
// 换成 recordRuntimeEvent（追加 + 整段重放 + 写回 state），代价是每次失败多约 60ms（实测 24.7k 条事件），
// 失败本身有 30 秒合并且是罕见路径，可以接受。
import { recordRuntimeEvent } from './runtime/runtime-event-log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_EVENTS = path.join(ROOT, 'state', 'runtime-events.jsonl');

/** 同会话合并窗口：这段时间内的连续失败只落一条，避免一次断网刷出十几条。 */
export const ACTION_FAIL_COALESCE_MS = 30_000;

const lastAt = new Map(); // key -> 上次落账时间

/**
 * 记一次动作失败。
 * @param {{action?:string, detail?:string, channel?:string, at?:number, eventsFile?:string, key?:string}} opts
 * @returns {{ok:boolean, reason?:string, coalesced?:boolean}}
 */
export function noteActionFailed(opts = {}) {
  const now = Number.isFinite(Number(opts.at)) && Number(opts.at) > 0 ? Number(opts.at) : Date.now();
  const action = String(opts.action || '发消息').slice(0, 40);
  const channel = String(opts.channel || '').slice(0, 40);
  const detail = String(opts.detail || '').slice(0, 160);
  const key = String(opts.key || channel || action);
  const prev = lastAt.get(key) || 0;
  if (now - prev < ACTION_FAIL_COALESCE_MS) return { ok: false, reason: 'coalesced', coalesced: true };
  lastAt.set(key, now);
  pendingKeys.add(key); // 欠着这一笔，等它真送出去再销账
  // 合并表别无限长：超过 200 个 key 就清掉最老的（这里只是节流表，丢了也不丢事实）。
  if (lastAt.size > 200) {
    const oldest = [...lastAt.entries()].sort((a, b) => a[1] - b[1]).slice(0, 100);
    for (const [k] of oldest) lastAt.delete(k);
  }
  try {
    const r = recordRuntimeEvent(opts.eventsFile || DEFAULT_EVENTS, opts.stateFile, {
      type: 'action-failed',
      status: 'observed',
      at: now,
      action,
      detail,
      channel,
      source_ref: 'bridge-send',
      writer: 'bridge',
      dedupeKey: `action-failed:${key}:${now}`
    }, now);
    return r && r.ok === false ? { ok: false, reason: r.reason || 'rejected' } : { ok: true };
  } catch (error) {
    return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 120) };
  }
}

/** 只读：给测试与探针用。 */
export function resetForTest() { lastAt.clear(); pendingKeys.clear(); }

// 未结清的事（2026-12-16 晚）：只有「先失败过、后来真的送出去了」才需要销账。
// 每次发言都写一条 succeeded 会把事件流灌满，所以先用内存表筛：失败过的 key 才记账。
// 代价：重启后内存表清空，重启前那条未结清要等 30 分钟浮窗自然过期（7 天归档兜底），
// 不会永久挂着，也不会误关别人的账。
const pendingKeys = new Set();

/**
 * 记一次「这次真送出去了」。只对先前失败过的同一会话记账，用来销掉未结清的那件事。
 * @param {{channel?:string, at?:number, eventsFile?:string, key?:string}} opts
 * @returns {{ok:boolean, skipped?:boolean, reason?:string}}
 */
export function noteActionSucceeded(opts = {}) {
  const channel = String(opts.channel || '').slice(0, 40);
  const key = String(opts.key || channel || '');
  if (!key || !pendingKeys.has(key)) return { ok: false, skipped: true, reason: 'nothing-pending' };
  const now = Number.isFinite(Number(opts.at)) && Number(opts.at) > 0 ? Number(opts.at) : Date.now();
  try {
    // 2026-12-20：销账也必须「追加 + 重放 + 写回缓存」，否则 lastActionFailure 永远清不掉
    // （同 noteActionFailed 的坑：appendRuntimeEvent 只追加，缓存代次会永久落后重放）。
    const r = recordRuntimeEvent(opts.eventsFile || DEFAULT_EVENTS, opts.stateFile, {
      type: 'action-succeeded',
      status: 'observed',
      at: now,
      action: '发消息',
      channel,
      source_ref: 'bridge-send',
      writer: 'bridge',
      dedupeKey: `action-succeeded:${key}:${now}`
    }, now);
    if (r && r.ok === false) return { ok: false, reason: r.reason || 'rejected' };
    pendingKeys.delete(key); // 落账成功才销内存表；失败留着重试
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 120) };
  }
}
