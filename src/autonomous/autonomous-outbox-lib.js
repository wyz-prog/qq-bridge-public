// 主动社交 outbox（2026-12-10）：把「想说的事」先攒进队列，再由节奏闸门按点发出。
//
// 为什么要有这一层：
//   现有 socialGate 只回答「此刻能不能发」，但事件（收到消息 / 心跳发现新经历 /
//   审计出现值得分享的事）是零散到达的——来一条就想立刻发一条，既刷屏又容易在
//   她正忙/正烦时插话。outbox 是事件与发送之间的缓冲：事件只负责写入，发送只看
//   节奏闸门，两者解耦。它不改 socialGate 的任何既有判据，只在前面加一层队列。
//
// 铁律：
//   1. 默认 enabled=false：没显式开，enqueue 只写队列、drain 一律不返回可发项——
//      沙箱先验，绝不默认外发（群消息不可逆）。
//   2. 顶层零副作用、零网络、零模型调用：import 不读盘、不建目录；所有异常转成
//      {ok:false,reason}，绝不抛。
//   3. 事件类型白名单 + 目标白名单：没配允许目标的事件只进队列、永不被 drain 到。
//   4. 去重按 kind+reason 在时间窗内判重，防同一件事被反复写入。
//   5. 免打扰时段（quietFromHour~quietToHour）内不发——这是「她睡了」，不是「她不想说」。
import fs from 'node:fs';
import path from 'node:path';
import { absPathJoin as absPath, clampNumLoose as clampNum } from '../shared-utils.js';
import { localDay } from '../memory/memory-validity-lib.js';

export const OUTBOX_DEFAULTS = Object.freeze({
  enabled: false,            // 默认关：沙箱先验，绝不默认外发
  sandbox: true,             // 默认沙箱：只写队列、不喂发送器
  file: 'state/autonomous/outbox.jsonl',
  maxItems: 200,
  maxPerDay: 1,
  minGapMs: 21600000,        // 6 小时内最多一条
  quietFromHour: 23,         // 免打扰 23:00–07:00
  quietToHour: 7,
  dedupeWindowMs: 3600000,   // 1 小时内同 kind+reason 判重
  allowedKinds: Object.freeze(['message', 'experience', 'audit']),
  allowedTargets: Object.freeze([]) // 空 = 没有任何目标被允许发送
});

function clampInt(v, def, min, max) {
  return Math.floor(clampNum(v, def, min, max));
}

export function resolveOutboxConfig(cfg = {}) {
  const raw = cfg?.autonomous?.outbox;
  if (raw === false) return { ...OUTBOX_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = OUTBOX_DEFAULTS;
  const kinds = Array.isArray(r.allowedKinds) && r.allowedKinds.length
    ? r.allowedKinds.filter((x) => typeof x === 'string' && d.allowedKinds.includes(x))
    : [...d.allowedKinds];
  const targets = Array.isArray(r.allowedTargets)
    ? r.allowedTargets.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : [];
  return {
    enabled: r.enabled === true,
    sandbox: r.sandbox !== false,
    file: typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file,
    maxItems: clampInt(r.maxItems, d.maxItems, 1, 2000),
    maxPerDay: clampInt(r.maxPerDay, d.maxPerDay, 1, 20),
    minGapMs: clampInt(r.minGapMs, d.minGapMs, 0, 7 * 86400000),
    quietFromHour: clampInt(r.quietFromHour, d.quietFromHour, 0, 23),
    quietToHour: clampInt(r.quietToHour, d.quietToHour, 0, 23),
    dedupeWindowMs: clampInt(r.dedupeWindowMs, d.dedupeWindowMs, 0, 7 * 86400000),
    allowedKinds: kinds,
    allowedTargets: targets
  };
}

export function outboxPath(root = '', cfg = {}) {
  return absPath(root, resolveOutboxConfig(cfg).file);
}

export function readOutbox({ root = '', cfg = {}, fsImpl = fs } = {}) {
  let obj;
  try { obj = JSON.parse(fsImpl.readFileSync(outboxPath(root, cfg), 'utf8')); } catch { return []; }
  const list = Array.isArray(obj) ? obj : (Array.isArray(obj?.items) ? obj.items : []);
  return list.filter((it) => it && typeof it === 'object' && Number.isFinite(Number(it.at)));
}

function writeOutbox(items, { root = '', cfg = {}, fsImpl = fs } = {}) {
  const file = outboxPath(root, cfg);
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 2), 'utf8');
    fsImpl.renameSync(tmp, file);
    return { ok: true, file, count: items.length };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80) };
  }
}

/**
 * 写入一条事件。event 形如 {kind, reason, text, target, payload}。
 * 无论总闸开没开都写（事件留痕），但 type/target 不在白名单的会被标 dropped。
 */
export function enqueue({
  root = '', cfg = {}, event = {}, at = Date.now(), fsImpl = fs
} = {}) {
  try {
    const c = resolveOutboxConfig(cfg);
    const kind = String(event?.kind ?? '').trim();
    const reason = String(event?.reason ?? '').trim();
    const now = Number(at);
    const atMs = Number.isFinite(now) ? now : Date.now();
    if (!c.allowedKinds.includes(kind)) {
      return { ok: false, reason: 'kind-not-allowed:' + (kind || '空') };
    }
    const items = readOutbox({ root, cfg, fsImpl });
    // 去重：同 kind+reason 在窗口内不重复写
    if (reason && c.dedupeWindowMs > 0) {
      const dup = items.some((it) => it.kind === kind && it.reason === reason
        && atMs - Number(it.at) < c.dedupeWindowMs && it.status !== 'dropped');
      if (dup) return { ok: false, reason: 'duplicate', duplicate: true };
    }
    const target = String(event?.target ?? '').trim();
    const targetOk = !c.allowedTargets.length || c.allowedTargets.includes(target);
    const item = {
      id: `${atMs}-${kind}-${Math.random().toString(36).slice(2, 8)}`,
      at: atMs,
      kind,
      reason: reason.slice(0, 120),
      text: String(event?.text ?? '').slice(0, 500),
      target,
      payload: event?.payload && typeof event.payload === 'object' ? event.payload : {},
      status: targetOk ? 'pending' : 'dropped',
      dropReason: targetOk ? undefined : 'target-not-allowed'
    };
    items.push(item);
    const kept = items.slice(-c.maxItems);
    const w = writeOutbox(kept, { root, cfg, fsImpl });
    if (!w.ok) return w;
    return { ok: true, item, count: kept.length };
  } catch (e) {
    return { ok: false, reason: 'error:' + String(e?.message ?? e).slice(0, 100) };
  }
}

/** 免打扰：23→7 这种跨午夜区间也能正确判定。 */
export function isQuietHour(hour, cfg = {}) {
  const c = resolveOutboxConfig(cfg);
  const h = ((Math.floor(Number(hour)) % 24) + 24) % 24;
  const from = c.quietFromHour;
  const to = c.quietToHour;
  if (from === to) return false;
  return from < to ? (h >= from && h < to) : (h >= from || h < to);
}

/**
 * drain 闸门：总闸 / 沙箱 / 免打扰 / 目标白名单 / 频次 / 最小间隔。
 * 只回答「此刻能不能从队列取一条去发」，不碰发送器。
 */
export function drainGate({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveOutboxConfig(cfg);
  if (!c.enabled) return { allow: false, reason: 'disabled' };
  if (c.sandbox) return { allow: false, reason: 'sandbox' };
  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();
  const d = new Date(now);
  if (isQuietHour(d.getHours(), cfg)) return { allow: false, reason: 'quiet-hour' };
  if (!c.allowedTargets.length) return { allow: false, reason: 'no-target' };
  const items = readOutbox({ root, cfg, fsImpl });
  const sent = items.filter((it) => it.status === 'sent');
  const today = localDay(now);
  const todayCount = sent.filter((it) => localDay(Number(it.at)) === today).length;
  if (todayCount >= c.maxPerDay) return { allow: false, reason: 'daily-limit' };
  const lastAt = sent.reduce((m, it) => Math.max(m, Number(it.at) || 0), 0);
  if (lastAt && now - lastAt < c.minGapMs) return { allow: false, reason: 'min-gap' };
  return { allow: true, reason: 'ok' };
}

/** 取一条可发的 pending 项（不改状态），供调用方喂给发送器。 */
export function pickDue({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const gate = drainGate({ root, cfg, at, fsImpl });
  if (!gate.allow) return { ok: false, reason: gate.reason };
  const c = resolveOutboxConfig(cfg);
  const items = readOutbox({ root, cfg, fsImpl });
  const due = items.find((it) => it.status === 'pending'
    && (!c.allowedTargets.length || c.allowedTargets.includes(it.target)));
  if (!due) return { ok: false, reason: 'empty' };
  return { ok: true, item: due, gate };
}

/** 标记发送结果：sent / failed（failed 回到 pending 但不计入去重，可重试）。 */
export function markSent({
  root = '', cfg = {}, ids = [], outcome = 'sent', at = Date.now(), fsImpl = fs
} = {}) {
  try {
    const idSet = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean));
    const items = readOutbox({ root, cfg, fsImpl });
    const status = outcome === 'ok' ? 'sent' : (outcome === 'dropped' ? 'dropped' : 'pending');
    let changed = 0;
    for (const it of items) {
      if (idSet.has(it.id)) { it.status = status; it.sentAt = Number(at) || Date.now(); changed += 1; }
    }
    const w = writeOutbox(items, { root, cfg, fsImpl });
    if (!w.ok) return w;
    return { ok: true, changed, count: items.length };
  } catch (e) {
    return { ok: false, reason: 'error:' + String(e?.message ?? e).slice(0, 100) };
  }
}

export const DEFAULTS = OUTBOX_DEFAULTS;
