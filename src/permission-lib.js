// 欲望申请的审批账本：把「她在 QQ 里随口说的一句想要」变成可追踪的 pending → 同意/拒绝 → 租约。
//
// 和 DSH 的 pending 工具审批**分开**：
//   · DSH 的审批是「这次工具调用要不要放行」，一次 allowed-once；
//   · 这里是「她想要的一件事」，批准后落一张短租约，跟具体工具调用无关。
//
// 呈现层不要求她填字段：她说什么就记什么（parseDesireText 最多把 why/cost 从句摘出来），
// 申请编号只在账本和审计里，不往对话里发，也不生成审批卡。

import fs from 'node:fs';
import { readJsonl } from './shared-utils.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { decideDesire } from './desire-lib.js';

export const PERMISSION_DEFAULTS = Object.freeze({
  // 申请在对话里等老大回复的窗口：30 分钟。隔话题/超时都失效。
  requestTtlMs: 30 * 60 * 1000,
  // 批准后的租约：默认 24 小时，够她去做那件事；过期自动失效。
  leaseTtlMs: 24 * 60 * 60 * 1000,
  maxRequests: 2000,
  maxLeases: 2000
});

export function resolvePermissionConfig(cfg = {}) {
  const p = (cfg && cfg.permissions) || {};
  const d = (cfg && cfg.desire) || {};
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    requestTtlMs: num(p.requestTtlMs ?? d.approvalTtlMs, PERMISSION_DEFAULTS.requestTtlMs, 60_000, 24 * 3600_000),
    leaseTtlMs: num(p.leaseTtlMs, PERMISSION_DEFAULTS.leaseTtlMs, 60_000, 30 * 86400_000),
    maxRequests: num(p.maxRequests, PERMISSION_DEFAULTS.maxRequests, 50, 20000),
    maxLeases: num(p.maxLeases, PERMISSION_DEFAULTS.maxLeases, 50, 20000)
  };
}

export function permissionPaths(stateDir) {
  const dir = path.join(stateDir, 'permissions');
  return {
    dir,
    requests: path.join(dir, 'requests.jsonl'),
    leases: path.join(dir, 'leases.json')
  };
}


function clean(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}

/**
 * 自由文本 → want / why / cost。
 * 只做轻量摘取，不要求她按字段说话：want 保留她的原话，why/cost 有从句就顺手记下。
 */
export function parseDesireText(text) {
  const raw = clean(text, 160);
  if (!raw) return { want: '', why: '', cost: '' };
  const whyM = raw.match(/(?:因为|不然|要不然|否则|主要是)([^。！？!?]{0,120})/);
  const costM = raw.match(/((?:要花|花钱|多少钱|代价|会员|充值|买断|开通|开会员|付费)[^。！？!?]{0,80})/);
  return {
    want: raw,
    why: whyM ? clean(whyM[0], 300) : '',
    cost: costM ? clean(costM[1], 120) : ''
  };
}

export function readRequests(stateDir, { limit = 0 } = {}) {
  const rows = readJsonl(permissionPaths(stateDir).requests);
  const n = Number(limit);
  return n > 0 ? rows.slice(-n) : rows;
}

function saveRequests(stateDir, rows, { cfg = {} } = {}) {
  const c = resolvePermissionConfig(cfg);
  const list = (Array.isArray(rows) ? rows : []).slice(-c.maxRequests);
  const p = permissionPaths(stateDir);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.requests, list.map((r) => JSON.stringify(r)).join('\n') + (list.length ? '\n' : ''), 'utf8');
  return list.length;
}

export function readLeases(stateDir, { at = Date.now(), activeOnly = true } = {}) {
  let rows = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(permissionPaths(stateDir).leases, 'utf8'));
    rows = Array.isArray(parsed) ? parsed : [];
  } catch {
    rows = [];
  }
  if (!activeOnly) return rows;
  return rows.filter((l) => !l.revokedAt && Number(l.expiresAt || 0) > Number(at));
}

function saveLeases(stateDir, rows, { cfg = {} } = {}) {
  const c = resolvePermissionConfig(cfg);
  const list = (Array.isArray(rows) ? rows : []).slice(-c.maxLeases);
  const p = permissionPaths(stateDir);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.leases, JSON.stringify(list, null, 2) + '\n', 'utf8');
  return list.length;
}

function newId(prefix, at) {
  return `${prefix}-${Number(at).toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * 记一条待批申请。同一个会话里已有 pending 的，旧的那条标 superseded——
 * 只让最新一条占着审批位，避免老大回一句「行」不知道批的是哪件。
 */
export function recordRequest(stateDir, {
  desireId, key, want = '', why = '', cost = '', at = Date.now(), ttlMs = null, note = ''
} = {}, { cfg = {} } = {}) {
  const c = resolvePermissionConfig(cfg);
  if (!desireId || !key) return { ok: false, reason: 'missing-desire-or-key' };
  const rows = readRequests(stateDir);
  for (const r of rows) {
    if (r.status !== 'pending') continue;
    if (r.key === String(key) || r.desireId === String(desireId)) {
      r.status = 'superseded';
      r.decidedAt = Number(at);
      r.decidedBy = 'new-request';
      r.note = 'superseded';
    }
  }
  const request = {
    id: newId('p', at),
    desireId: String(desireId),
    key: String(key),
    want: clean(want, 160),
    why: clean(why, 300),
    cost: clean(cost, 160),
    status: 'pending',
    createdAt: Number(at),
    expiresAt: Number(at) + (Number(ttlMs) > 0 ? Number(ttlMs) : c.requestTtlMs),
    decidedAt: null,
    decidedBy: null,
    note: clean(note, 200)
  };
  rows.push(request);
  saveRequests(stateDir, rows, { cfg });
  return { ok: true, request };
}

export function updateRequest(stateDir, id, patch = {}, { cfg = {} } = {}) {
  const rows = readRequests(stateDir);
  const row = rows.find((r) => r.id === String(id));
  if (!row) return { ok: false, reason: 'not-found' };
  Object.assign(row, patch || {});
  saveRequests(stateDir, rows, { cfg });
  return { ok: true, request: row };
}

/** 找这个会话当前还在窗口内的 pending 申请；顺手把过期的标 expired。 */
export function latestPendingRequest(stateDir, { key, at = Date.now() } = {}, { cfg = {} } = {}) {
  const rows = readRequests(stateDir);
  let changed = false;
  let found = null;
  for (const r of rows) {
    if (r.status !== 'pending' || r.key !== String(key)) continue;
    if (Number(r.expiresAt || 0) <= Number(at)) {
      r.status = 'expired';
      r.decidedAt = Number(at);
      r.decidedBy = 'clock';
      r.note = 'ttl-expired';
      changed = true;
      continue;
    }
    if (!found || Number(r.createdAt) > Number(found.createdAt)) found = r;
  }
  if (changed) saveRequests(stateDir, rows, { cfg });
  return found;
}

export function grantLease(stateDir, {
  desireId, requestId = '', key = '', want = '', scope = 'desire', targets = [],
  quota = 1, ttlMs = null, grantedBy = 'owner', at = Date.now(), note = ''
} = {}, { cfg = {} } = {}) {
  const c = resolvePermissionConfig(cfg);
  if (!desireId) return { ok: false, reason: 'missing-desire' };
  const leases = readLeases(stateDir, { activeOnly: false });
  // 同一件事的老租约先吊销，避免一物多租。
  for (const l of leases) {
    if (String(l.desireId) === String(desireId) && !l.revokedAt) {
      l.revokedAt = Number(at);
      l.revokeNote = 'superseded';
    }
  }
  const lease = {
    id: newId('l', at),
    desireId: String(desireId),
    requestId: String(requestId || ''),
    key: String(key || ''),
    scope: clean(scope, 40) || 'desire',
    targets: (Array.isArray(targets) && targets.length ? targets : (want ? [want] : [])).map((x) => clean(x, 160)),
    quota: Math.max(1, Number(quota) || 1),
    used: 0,
    grantedBy: String(grantedBy || 'owner'),
    grantedAt: Number(at),
    expiresAt: Number(at) + (Number(ttlMs) > 0 ? Number(ttlMs) : c.leaseTtlMs),
    revokedAt: null,
    note: clean(note, 200)
  };
  leases.push(lease);
  saveLeases(stateDir, leases, { cfg });
  return { ok: true, lease };
}

export function findLeaseByDesire(stateDir, desireId, { at = Date.now() } = {}) {
  return readLeases(stateDir, { at }).find((l) => String(l.desireId) === String(desireId)) || null;
}

export function revokeLease(stateDir, id, { at = Date.now(), note = '' } = {}, { cfg = {} } = {}) {
  const leases = readLeases(stateDir, { activeOnly: false });
  const lease = leases.find((l) => l.id === String(id));
  if (!lease) return { ok: false, reason: 'not-found' };
  lease.revokedAt = Number(at);
  lease.revokeNote = clean(note, 200);
  saveLeases(stateDir, leases, { cfg });
  return { ok: true, lease };
}

const APPROVE_RE = /^(同意|可以|行|好|批准|准了|准|没问题|ok|okay|yes|嗯可以|行吧)[。.!！?？\s]*$/i;
const REJECT_RE = /^(不行|不可以|算了|不要|拒绝|别了|不用了|no|n)[。.!！?？\s]*$/i;
const AMBIGUOUS_RE = /^(嗯|嗯嗯|啊|哦|\?|？|再说|再说吧|看看吧|想想|考虑一下|不知道|随便|到时候再说|回头再说)[。.!！?？\s]*$/i;

export function classifyDesireReply(text) {
  const t = String(text ?? '').trim();
  if (APPROVE_RE.test(t)) return 'approve';
  if (REJECT_RE.test(t)) return 'reject';
  if (AMBIGUOUS_RE.test(t)) return 'ambiguous';
  return 'topic-change';
}

/**
 * 老大在同一个会话里的一句回复。
 *   approve  → 申请 approved + 欲望 granted + 落租约；消费这条消息
 *   reject   → 申请 denied + 欲望 denied；消费这条消息
 *   ambiguous→ 保持 pending，消息照常进模型
 *   其他话题 → 申请 cancelled，欲望仍 pending；消息照常进模型
 */
export function applyDesireVerdict(stateDir, { text, key, isOwner = false, at = Date.now() } = {}, { cfg = {} } = {}) {
  if (!isOwner) return { consumed: false, outcome: 'not-owner' };
  const req = latestPendingRequest(stateDir, { key, at }, { cfg });
  if (!req) return { consumed: false, outcome: 'no-pending' };
  const verdict = classifyDesireReply(text);
  if (verdict === 'ambiguous') {
    return { consumed: false, outcome: 'ambiguous', request: req };
  }
  if (verdict === 'topic-change') {
    updateRequest(stateDir, req.id, {
      status: 'cancelled', decidedAt: Number(at), decidedBy: 'topic-change', note: 'topic-changed'
    }, { cfg });
    return { consumed: false, outcome: 'topic-changed', request: req };
  }
  if (verdict === 'approve') {
    updateRequest(stateDir, req.id, {
      status: 'approved', decidedAt: Number(at), decidedBy: 'owner'
    }, { cfg });
    const d = decideDesire(stateDir, req.desireId, 'granted', {
      at, decidedBy: 'owner', note: 'qq-approve'
    }, { cfg });
    const l = grantLease(stateDir, {
      desireId: req.desireId, requestId: req.id, key, want: req.want,
      targets: [req.want], quota: 1, grantedBy: 'owner', at, note: 'qq-approve'
    }, { cfg });
    return { consumed: true, outcome: 'granted', request: req, desire: d.desire, lease: l.lease };
  }
  updateRequest(stateDir, req.id, {
    status: 'denied', decidedAt: Number(at), decidedBy: 'owner'
  }, { cfg });
  const d = decideDesire(stateDir, req.desireId, 'denied', {
    at, decidedBy: 'owner', note: 'qq-deny'
  }, { cfg });
  return { consumed: true, outcome: 'denied', request: req, desire: d.desire };
}
