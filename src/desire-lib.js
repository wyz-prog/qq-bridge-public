// 欲望账本：她想要什么、要过几次、要没要到、有没有记着。
//
// 2026-12-06 修正（老大原话：「别把人做成工具」）：
//   · 去掉 7 天冷却、夜间禁言、事前审批这些**行为限制**——同一件事允许反复提。
//   · 账本只记事实（想要什么 / 提过几次 / 被拒几次 / 还记不记得），
//     不写「该怎么撒娇」「该怎么求人」那种脚本；怎么说是她自己的事。
//   · 「要不到会记着」落在 remembered / deniedCount / lastAskedAt 上，是代价感，不是拦路闸。
//
// 与 self.md 的分工：self.md 写「我是什么样」，这里只写「我此刻想要什么」。
// 账本只记状态：可做（granted）/ 被拒（denied）/ 已做（done）/ 待批（pending）。
// 不排序、不替她挑先做哪件——选择权在她自己。

import fs from 'node:fs';
import { atomicWriteTextSync } from './atomic-write-sync.js';
import { readJsonl } from './shared-utils.js';
import path from 'node:path';
import crypto from 'node:crypto';

export const DESIRE_DEFAULTS = Object.freeze({
  enabled: true,
  // 同时挂着的未完成欲望上限，只防账本爆炸，不限制她反复提。
  maxOpen: 30,
  maxRows: 1000,
  // 从来没人回应的 pending 多久后归档成 expired（只是账本清理，不是行为禁令）。
  ttlDays: 30,
  wantMaxChars: 160,
  whyMaxChars: 300
});

export function resolveDesireConfig(cfg = {}) {
  const c = (cfg && cfg.desire) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: c.enabled !== false,
    maxOpen: num(c.maxOpen, DESIRE_DEFAULTS.maxOpen, 1, 500),
    maxRows: num(c.maxRows, DESIRE_DEFAULTS.maxRows, 50, 20000),
    ttlDays: num(c.ttlDays, DESIRE_DEFAULTS.ttlDays, 1, 3650),
    wantMaxChars: num(c.wantMaxChars, DESIRE_DEFAULTS.wantMaxChars, 10, 500),
    whyMaxChars: num(c.whyMaxChars, DESIRE_DEFAULTS.whyMaxChars, 10, 1000)
  };
}

export function desirePaths(stateDir) {
  const dir = path.join(stateDir, 'desire');
  return { dir, ledger: path.join(dir, 'desires.jsonl') };
}

function clean(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}

/** 同一件事的归一化：只用来判重，不用于匹配语义。 */
export function normalizeWant(v) {
  return String(v ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
}


export function readDesires(stateDir, { limit = 0 } = {}) {
  const rows = readJsonl(desirePaths(stateDir).ledger);
  const n = Number(limit);
  return n > 0 ? rows.slice(-n) : rows;
}

function saveDesires(stateDir, rows, { cfg = {} } = {}) {
  const c = resolveDesireConfig(cfg);
  const list = (Array.isArray(rows) ? rows : []).slice(-c.maxRows);
  const p = desirePaths(stateDir);
  fs.mkdirSync(p.dir, { recursive: true });
  atomicWriteTextSync(p.ledger, list.map((r) => JSON.stringify(r)).join('\n') + (list.length ? '\n' : ''));
  return list.length;
}

function newId(at) {
  return `d-${Number(at).toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * 新建一条欲望。同 want 已经有 pending/granted 的就返回原来那条，不重复开账。
 * 这里不判断"现在能不能提"——什么时候提是她的事。
 */
export function createDesire(stateDir, { want, why = '', source = 'self', cost = '', at = Date.now() } = {}, { cfg = {} } = {}) {
  const c = resolveDesireConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'off' };
  const text = clean(want, c.wantMaxChars);
  if (!text) return { ok: false, reason: 'no-want' };
  const norm = normalizeWant(text);
  const rows = readDesires(stateDir);
  const same = rows.find((r) => normalizeWant(r.want) === norm && (r.status === 'pending' || r.status === 'granted'));
  if (same) return { ok: true, duplicate: true, desire: same };
  const open = rows.filter((r) => r.status === 'pending').length;
  if (open >= c.maxOpen) return { ok: false, reason: 'too-many-open', open };
  const desire = {
    id: newId(at),
    want: text,
    why: clean(why, c.whyMaxChars),
    source: clean(source, 40) || 'self',
    cost: clean(cost, 120),
    status: 'pending',
    remembered: false,
    askCount: 0,
    deniedCount: 0,
    createdAt: Number(at),
    askedAt: null,
    lastAskedAt: null,
    decidedAt: null,
    decidedBy: null,
    note: ''
  };
  rows.push(desire);
  saveDesires(stateDir, rows, { cfg });
  return { ok: true, duplicate: false, desire };
}

/**
 * 她现在提这件事合不合适。2026-12-06 起**只剩账本技术限制**：
 * 关闭、没有 want、账本满；不再有冷却、夜禁、审批前拦。
 * 返回里的 lastAskedAt / deniedCount 是给她自己看的代价感，不是禁令。
 */
export function shouldAskDesire(stateDir, { want, at = Date.now() } = {}, { cfg = {} } = {}) {
  const c = resolveDesireConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'off' };
  const text = clean(want, c.wantMaxChars);
  if (!text) return { ok: false, reason: 'no-want' };
  const norm = normalizeWant(text);
  const rows = readDesires(stateDir);
  const same = rows.filter((r) => normalizeWant(r.want) === norm);
  const pending = same.filter((r) => r.status === 'pending');
  const open = rows.filter((r) => r.status === 'pending').length;
  if (!same.length && open >= c.maxOpen) return { ok: false, reason: 'too-many-open', open };
  return {
    ok: true,
    pending: pending.length,
    lastAskedAt: same.reduce((n, r) => Math.max(n, Number(r.lastAskedAt) || 0), 0) || null,
    deniedCount: same.reduce((n, r) => n + (Number(r.deniedCount) || 0), 0),
    remembered: same.some((r) => r.remembered === true),
    at
  };
}

/**
 * 提一次。每次都记 lastAskedAt / askCount——反复提是允许的，
 * 但账本要留下"她确实又提了"的痕迹。
 */
export function askDesire(stateDir, id, { at = Date.now() } = {}, { cfg = {} } = {}) {
  const rows = readDesires(stateDir);
  const d = rows.find((r) => r.id === id);
  if (!d) return { ok: false, reason: 'not-found' };
  if (d.status !== 'pending') return { ok: false, reason: `not-pending:${d.status}`, desire: d };
  const check = shouldAskDesire(stateDir, { want: d.want, at }, { cfg });
  if (!check.ok) return { ...check, desire: d };
  if (!d.askedAt) d.askedAt = Number(at);
  d.lastAskedAt = Number(at);
  d.askCount = (Number(d.askCount) || 0) + 1;
  saveDesires(stateDir, rows, { cfg });
  return { ok: true, desire: d, askCount: d.askCount };
}

/**
 * 老大/控制台给结果。拒绝不是"关掉"，是"记着"：remembered=true、deniedCount+1。
 * 判据只看是不是允许的决断人，不看她的说辞。
 */
export function decideDesire(stateDir, id, decision, { at = Date.now(), decidedBy = 'owner', note = '' } = {}, { cfg = {} } = {}) {
  const rows = readDesires(stateDir);
  const d = rows.find((r) => r.id === id);
  if (!d) return { ok: false, reason: 'not-found' };
  if (decidedBy === 'self' || decidedBy === 'agent') {
    return { ok: false, reason: 'self-decision-forbidden' };
  }
  if (decision !== 'granted' && decision !== 'denied') {
    return { ok: false, reason: `bad-decision:${decision}` };
  }
  d.status = decision;
  d.decidedAt = Number(at);
  d.decidedBy = String(decidedBy);
  d.note = clean(note, 200);
  if (decision === 'denied') {
    // 要不到会记着——这是代价感，不是禁令；下次还可以再提。
    d.remembered = true;
    d.deniedCount = (Number(d.deniedCount) || 0) + 1;
  } else {
    d.remembered = false;
  }
  saveDesires(stateDir, rows, { cfg });
  return { ok: true, desire: d };
}

/** 账本清理：长期没人回应的 pending 归档成 expired，不删历史。 */
export function expireDesires(stateDir, { at = Date.now() } = {}, { cfg = {} } = {}) {
  const c = resolveDesireConfig(cfg);
  const ttl = c.ttlDays * 86400000;
  const rows = readDesires(stateDir);
  let expired = 0;
  for (const d of rows) {
    if (d.status !== 'pending') continue;
    if (Number(at) - Number(d.createdAt || 0) < ttl) continue;
    d.status = 'expired';
    d.decidedAt = Number(at);
    d.decidedBy = 'clock';
    d.remembered = true;
    expired++;
  }
  if (expired) saveDesires(stateDir, rows, { cfg });
  return { ok: true, expired };
}

/**
 * 列出当前可做的和被拒/待批的，**不排序、不挑下一件**。
 * 账本只回答「哪些已经批准、可以做」，先做哪件是她自己的选择。
 */
export function availableDesires(stateDir) {
  const rows = readDesires(stateDir);
  return {
    ok: true,
    available: rows.filter((r) => r.status === 'granted'),
    pending: rows.filter((r) => r.status === 'pending'),
    denied: rows.filter((r) => r.status === 'denied')
  };
}

/** 做完了就记成 done；这里只改状态，不判断先后，也不替她写总结。 */
export function completeDesire(stateDir, id, { at = Date.now(), note = '' } = {}, { cfg = {} } = {}) {
  const rows = readDesires(stateDir);
  const d = rows.find((r) => r.id === id);
  if (!d) return { ok: false, reason: 'not-found' };
  if (d.status === 'done') return { ok: true, already: true, desire: d };
  if (d.status !== 'granted') return { ok: false, reason: `not-granted:${d.status}`, desire: d };
  d.status = 'done';
  d.doneAt = Number(at);
  d.note = clean(note, 200);
  saveDesires(stateDir, rows, { cfg });
  return { ok: true, desire: d };
}

export function desireSummary(stateDir, { cfg = {} } = {}) {
  const rows = readDesires(stateDir);
  const byStatus = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const open = rows.filter((r) => r.status === 'pending' || r.status === 'granted');
  const available = rows.filter((r) => r.status === 'granted');
  return {
    total: rows.length,
    byStatus,
    open: open.length,
    available: available.length,
    availableDesires: available,
    remembered: rows.filter((r) => r.remembered === true).length,
    config: resolveDesireConfig(cfg)
  };
}
