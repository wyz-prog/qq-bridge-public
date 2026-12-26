// 主动查询的「用上了」回流（2026-12-12，补可观测最后半段）。
//
// 问题：面板早就能说「她自己查了 3 次」，但说不出一句更关键的——查回来的东西后来
// 有没有真用上。注入侧有 usage.jsonl 闭环（repeat/bad/silent），主动查询侧只有
// 「查了」，于是「主动查询率」再高也不知道是不是白查。
//
// 我们量不到「她念没念」，能量的是**这条经验后来是否真的对上了那个场景**：
// 召回给过的 id，如果随后被印证（同场景被 reinforce、被再次写入确认），
// 就算「用上了」。这条是代理指标，宁可窄也不许造：判「用上」需要事件，
// 不是看时间接近就算。
//
// 数据只有两种行（同一个 jsonl，按 k 分）：
//   {k:'open', at, sid, ids:[…]}            —— 一次主动召回，给了哪些 id
//   {k:'used', at, sid, ids:[…], why}       —— 其中哪些后来被用上（why 说依据）
// 只追加、有界（keep 行后滚成 .1），读的时候按 sid + ttl 配对。
import fs from 'node:fs';
import path from 'node:path';
import { readJsonl } from '../shared-utils.js';

export const RECALL_USE_DEFAULTS = Object.freeze({
  keep: 400,               // jsonl 最多留多少行，超了滚成 .1
  ttlMs: 6 * 60 * 60 * 1000, // 一次召回多久内被印证才算「用上」（6 小时）
  maxIds: 20               // 一次最多记多少个 id，防止大库里写爆
});

export function recallUsePath(stateDir) {
  return path.join(stateDir, 'experience', 'recall-use.jsonl');
}

function appendRow(stateDir, row, { keep = RECALL_USE_DEFAULTS.keep } = {}) {
  const file = recallUsePath(stateDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let n = 0;
    try { n = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length; } catch {}
    if (n >= keep) {
      try { fs.renameSync(file, `${file}.1`); } catch {}
    }
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    return true;
  } catch {
    // 观测不许拖垮召回：写不进去就算了，不抛。
    return false;
  }
}

/** 记一次主动召回：给了哪些 id。ids 为空也记（空手率本身是信息）。 */
export function recordRecallOpen(stateDir, { ids = [], sid = '', query = '', at = Date.now() } = {}, cfg = {}) {
  const maxIds = Number(cfg.maxIds) || RECALL_USE_DEFAULTS.maxIds;
  const list = [...new Set((ids || []).map((x) => String(x || '')).filter(Boolean))].slice(0, maxIds);
  return appendRow(stateDir, {
    k: 'open', at: Number(at) || Date.now(), sid: String(sid || ''), ids: list, qlen: String(query || '').length
  }, cfg);
}

/**
 * 把「这些 id 被用上了」写进账本。只在时间窗内、同 sid（或任一方无 sid）的 open 上算。
 * 返回命中的 open 条数——没有匹配的 open 就返回 0，不做任何补记。
 */
export function markRecallUsed(stateDir, { ids = [], why = '', sid = '', at = Date.now() } = {}, cfg = {}) {
  const ttl = Number(cfg.ttlMs) || RECALL_USE_DEFAULTS.ttlMs;
  const want = new Set((ids || []).map((x) => String(x || '')).filter(Boolean));
  if (!want.size) return 0;
  const now = Number(at) || Date.now();
  const opens = readJsonl(recallUsePath(stateDir), { limit: RECALL_USE_DEFAULTS.keep })
    .filter((r) => r && r.k === 'open' && Array.isArray(r.ids) && r.ids.length);
  let hits = 0;
  for (const o of opens) {
    if (Math.abs(now - (Number(o.at) || 0)) > ttl) continue;
    if (o.sid && sid && o.sid !== sid) continue;
    const matched = o.ids.filter((x) => want.has(String(x)));
    if (!matched.length) continue;
    appendRow(stateDir, { k: 'used', at: now, sid: String(o.sid || ''), ids: matched, why: String(why || '') }, cfg);
    hits++;
  }
  return hits;
}

/**
 * 账本统计：批次级（查了几次、几次用上）+ 条目级（给出去多少条、几条被用上）。
 * usedIds 用 open∪used 的交集算，同一批里多条被用上不重复计批次。
 */
export function recallUsageStats(stateDir, cfg = {}) {
  const rows = readJsonl(recallUsePath(stateDir), { limit: RECALL_USE_DEFAULTS.keep });
  const ttl = Number(cfg.ttlMs) || RECALL_USE_DEFAULTS.ttlMs;
  const opens = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    if (r.k === 'open') opens.push({ at: Number(r.at) || 0, sid: String(r.sid || ''), ids: Array.isArray(r.ids) ? r.ids.map(String) : [] });
  }
  const used = rows.filter((r) => r && r.k === 'used' && Array.isArray(r.ids));
  const usedBatches = new Set();
  const usedIds = new Set();
  for (const u of used) {
    const at = Number(u.at) || 0;
    let hit = false;
    for (let i = 0; i < opens.length; i++) {
      const o = opens[i];
      if (Math.abs(at - o.at) > ttl) continue;
      if (o.sid && u.sid && o.sid !== String(u.sid)) continue;
      const overlap = u.ids.some((x) => o.ids.includes(String(x)));
      if (!overlap) continue;
      usedBatches.add(i); hit = true;
      for (const x of u.ids) usedIds.add(String(x));
    }
    if (!hit) for (const x of u.ids) usedIds.add(String(x)); // 账本里有但配对不上的，仍算「被用过」
  }
  const opened = opens.length;
  const withIds = opens.filter((o) => o.ids.length).length;
  const itemTotal = opens.reduce((a, o) => a + o.ids.length, 0);
  const itemUsed = opens.reduce((a, o) => a + o.ids.filter((x) => usedIds.has(x)).length, 0);
  return {
    opened,
    withIds,
    empty: opened - withIds,
    batchesUsed: usedBatches.size,
    batchRate: withIds ? Number((usedBatches.size / withIds).toFixed(3)) : null,
    itemTotal,
    itemUsed,
    itemRate: itemTotal ? Number((itemUsed / itemTotal).toFixed(3)) : null,
    total: rows.length
  };
}