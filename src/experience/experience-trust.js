/**
 * 改库前的信任复核（2026-12-12，成熟度八维里「安全与来源」的那半段）。
 *
 * 已有的是**写入口**：来源带 `source{kind,ref,trust}`，低信任（<0.4）只能进 observe 攒证据。
 * 缺的是**改入口**：一条已经被污染的经验（比如当初从网页抄来的说法），后来被反复"强化"、
 * 被精炼改写、升到 strategy —— 改的时候没有任何人再问它出自哪。
 *
 * 这里补的就是那一问：**动已有条目之前，先比较它原本的信任和新证据的信任**。
 * 三种结局：
 *   apply          原条够可信，或新证据比原条更可信 → 照常改
 *   apply+demote   原条可疑但不算脏 → 允许强化，但降回 observe 并标 needsReview，等被印证
 *   queue          原条已经很脏（≤0.4）而新证据没更可信 → 原条一个字不动，改动进复核队列
 *
 * 只做判定和记账，不改别人的存储格式；动作由调用方按 decision 执行。
 */

import fs from 'node:fs';
import path from 'node:path';
import { SOURCE_TRUST_DEFAULT, normalizeSource } from './experience-store.js';

export const TRUST_REVIEW_DEFAULTS = Object.freeze({
  minTrust: 0.5,       // 低于这条线：原条算"可疑"，改动要留痕
  quarantineBelow: 0.4, // 低于这条线：与写入侧低信任线对齐，改动只进队列
  keep: 500             // 复核账本有界
});

export const TRUST_REVIEW_ACTIONS = ['apply', 'apply+demote', 'queue'];

/** 读一条经验的来源信任。没标来源的老条目按 unknown（0.5）算，不冤枉也不放过。 */
export function trustOf(item) {
  const trust = Number(item?.source?.trust);
  if (Number.isFinite(trust)) return Math.min(1, Math.max(0, trust));
  const kind = String(item?.source?.kind || 'unknown');
  return SOURCE_TRUST_DEFAULT[kind] ?? SOURCE_TRUST_DEFAULT.unknown;
}

export function resolveTrustReviewConfig(cfg = {}) {
  const raw = cfg?.trustReview ?? cfg ?? {};
  const pick = (k, d, lo, hi) => {
    const n = Number(raw?.[k]);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    minTrust: pick('minTrust', TRUST_REVIEW_DEFAULTS.minTrust, 0, 1),
    quarantineBelow: pick('quarantineBelow', TRUST_REVIEW_DEFAULTS.quarantineBelow, 0, 1),
    keep: Math.floor(pick('keep', TRUST_REVIEW_DEFAULTS.keep, 1, 100000))
  };
}

/**
 * 判定这次"改库"要不要先复核。
 *
 * @param {{before?: object, incomingSource?: object, cfg?: object, at?: number}} args
 *   before          已有条目（还没被改的那份）
 *   incomingSource  这次写入带的来源（可以不传，按 unknown 算）
 * @returns {{action: string, beforeTrust: number, incomingTrust: number, reason: string}}
 */
export function reviewUpdate({ before, incomingSource, cfg = {}, at = Date.now() } = {}) {
  const conf = resolveTrustReviewConfig(cfg);
  const beforeTrust = trustOf(before);
  const incomingTrust = trustOf({ source: normalizeSource(incomingSource) });
  const base = { beforeTrust, incomingTrust, at };
  if (beforeTrust >= conf.minTrust) {
    return { ...base, action: 'apply', reason: `原条信任 ${beforeTrust.toFixed(2)} 够高，照常改` };
  }
  if (incomingTrust > beforeTrust) {
    return { ...base, action: 'apply', reason: `新证据更可信（${beforeTrust.toFixed(2)}→${incomingTrust.toFixed(2)}），照常改并抬升来源` };
  }
  if (beforeTrust <= conf.quarantineBelow) {
    return { ...base, action: 'queue', reason: `原条信任 ${beforeTrust.toFixed(2)} 已低于 ${conf.quarantineBelow}，改动只进复核队列，原条不动` };
  }
  return { ...base, action: 'apply+demote', reason: `原条信任 ${beforeTrust.toFixed(2)} 偏低且新证据没更可信，改完降回 observe 等印证` };
}

export function trustReviewPath(stateDir) {
  return path.join(stateDir, 'experience', 'trust-review.jsonl');
}

/** 记一条复核。写失败不影响主流程（审计不能把正常写入拖死）。 */
export function appendTrustReview(stateDir, row = {}, { cfg = {}, log = () => {} } = {}) {
  const conf = resolveTrustReviewConfig(cfg);
  const file = trustReviewPath(stateDir);
  const entry = {
    at: Number(row.at) || Date.now(),
    id: row.id || '',
    action: row.action || 'queue',
    beforeTrust: Number(row.beforeTrust) || 0,
    incomingTrust: Number(row.incomingTrust) || 0,
    reason: String(row.reason || '').slice(0, 200)
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    // 有界：超过 keep 就只留最后 keep 行（重写一次，量小）
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > conf.keep) {
      fs.writeFileSync(file, lines.slice(-conf.keep).join('\n') + '\n', 'utf8');
    }
    return entry;
  } catch (e) {
    log(`[trust-review] 记账失败：${e.message}`);
    return null;
  }
}

export function readTrustReviews(stateDir, { limit = 50 } = {}) {
  try {
    const rows = fs.readFileSync(trustReviewPath(stateDir), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    const n = Number(limit);
    return n > 0 ? rows.slice(-n) : rows;
  } catch {
    return [];
  }
}

/** 裁决一条排队的复核：approve（认这条来源，抬信任）/ reject（不认，压着不放）。
 *  账本只追加，所以裁决写成一条 action:'resolved' 的新行，同一 id 后面的行说了算。 */
export function resolveTrustReview(stateDir, { id = '', resolution = 'approve', note = '', at = Date.now() } = {}, { cfg = {} } = {}) {
  const conf = resolveTrustReviewConfig(cfg);
  const file = trustReviewPath(stateDir);
  const row = {
    at: Number(at) || Date.now(),
    id: String(id || ''),
    action: 'resolved',
    resolution: resolution === 'reject' ? 'reject' : 'approve',
    note: String(note || '').slice(0, 200)
  };
  if (!row.id) return null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > conf.keep) fs.writeFileSync(file, lines.slice(-conf.keep).join('\n') + '\n', 'utf8');
    return row;
  } catch {
    return null;
  }
}

/** 面板用：复核队列里堆了多少、有多少条被降级过。 */
export function trustReviewStats(stateDir, { keep = TRUST_REVIEW_DEFAULTS.keep } = {}) {
  const rows = readTrustReviews(stateDir, { limit: keep });
  // 「已裁决」写在同一条 id 的后续 resolved 行上（账本只追加，不改旧行）。
  // 所以判待处理要按 id 看最后一条：最后一条还是 queue 才算还堆着。
  const lastById = new Map();
  for (const r of rows) if (r && r.id) lastById.set(r.id, r);
  const queued = rows.filter((r) => r.action === 'queue');
  const demoted = rows.filter((r) => r.action === 'apply+demote');
  const pending = queued.filter((r) => lastById.get(r.id) === r);
  const oldest = pending.length ? Math.min(...pending.map((r) => Number(r.at) || 0)) : null;
  return {
    total: rows.length,
    queued: queued.length,
    demoted: demoted.length,
    pending: pending.length,
    oldestPendingAt: oldest,
    days: oldest ? Math.round((Date.now() - oldest) / 86400000 * 10) / 10 : null
  };
}