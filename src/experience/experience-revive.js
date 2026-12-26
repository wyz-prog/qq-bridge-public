/**
 * 归档再激活（2026-12-14 夜，ADR-0075 探路）
 *
 * 缺口：12-13 补了「归档能查」（`archive-recall.mjs`），但查回来只是一条打印结果——
 * 条目还躺在 archive.jsonl 里，召回永远看不见它。遗忘这一维因此缺一块：
 * 过期/合并进冷层的经验，没有回到热区的路。
 *
 * 这里的复活很保守：命中判据沿用归档查询那套（中文字二元 / 英文整词、≥2 gram 才算），
 * 加分数闸；复活后不是原样回到 strategy，而是进 candidate、weight 0.4、conf 0.5——
 * 等于"先放回观察区"，被下一次印证才会长回去。同一 id 已在库中一律跳过，
 * 反复复活不会把同一条塞成两条。
 *
 * 每一次复活都落 `revival.jsonl`（id / 分数 / 触发器），冷启动是可审计的动作，不是悄悄改库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { bigrams, overlapHits, overlapScore } from './experience-core.js';
import { loadExperiences, persist } from './experience-store.js';
import { EXPERIENCE_DEFAULTS } from './experience-core.js';

const STOP = new Set(['一直', '就是', '这个', '那个', '什么', '我们', '他们', '她们', '觉得', '可以',
  '不是', '没有', '现在', '已经', '因为', '所以', '但是', '如果', '然后', '时候', '自己', '这样', '那样']);

export function revivalPath(stateDir) {
  return path.join(stateDir, 'experience', 'revival.jsonl');
}

/** 扫归档主文件 + 按月分片（分片里滚出去的同样算冷层，不能漏）。 */
export function loadArchiveRows(stateDir) {
  const rows = [];
  const main = path.join(stateDir, 'experience', 'archive.jsonl');
  const shardDir = path.join(stateDir, 'experience', 'archive');
  const files = [];
  if (fs.existsSync(main)) files.push(main);
  if (fs.existsSync(shardDir)) {
    for (const n of fs.readdirSync(shardDir).filter((x) => x.endsWith('.jsonl')).sort()) files.push(path.join(shardDir, n));
  }
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* 坏行跳过，不毁整批 */ }
    }
  }
  return rows;
}

/** 与 archive-recall 同口径的命中：≥2 gram，或单个非停用词（弱命中）。 */
export function findArchiveMatches(stateDir, queryText, { k = 5, minScore = 0.05 } = {}) {
  const qg = bigrams(queryText);
  if (!qg.size) return [];
  const weakSingle = qg.size === 1 && [...qg][0].length >= 2 && !STOP.has([...qg][0]);
  const hits = [];
  for (const r of loadArchiveRows(stateDir)) {
    const it = r.item || {};
    const text = `${it.scene || ''} ${it.when || ''} ${it.action || ''} ${it.evidence || ''} ${(it.tags || []).join(' ')}`;
    const n = overlapHits(qg, bigrams(text));
    if (n < 2 && !(weakSingle && n === 1)) continue;
    const score = Number(overlapScore(qg, bigrams(text)).toFixed(3));
    if (score < minScore) continue;
    hits.push({ score, grams: n, at: Number(r.at) || 0, reason: r.reason || '', item: it });
  }
  hits.sort((a, b) => (b.score - a.score) || (b.at - a.at));
  return hits.slice(0, k);
}

export function recordRevival(stateDir, entry = {}) {
  try {
    const p = revivalPath(stateDir);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, JSON.stringify(entry) + '\n', 'utf8');
    return { ok: true };
  } catch { return { ok: false }; }
}

export function revivalStats(stateDir) {
  let rows = [];
  try {
    rows = fs.readFileSync(revivalPath(stateDir), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return { n: 0, items: 0, maxScore: 0 }; }
  const ids = new Set(rows.map((r) => r.id).filter(Boolean));
  const scores = rows.map((r) => Number(r.score)).filter(Number.isFinite);
  return { n: rows.length, items: ids.size, maxScore: scores.length ? Number(Math.max(...scores).toFixed(3)) : 0 };
}

/**
 * 真复活：把命中的归档条目放回库（candidate / 低权重）。
 * dryRun 只算不写，给影子脚本用。
 */
export function reviveFromArchive(stateDir, queryText, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now(), k = 3, minScore = 0.15, dryRun = false } = {}) {
  const hits = findArchiveMatches(stateDir, queryText, { k, minScore });
  const store = loadExperiences(stateDir, ecfg);
  const known = new Set(store.items.map((i) => i.id).filter(Boolean));
  const picked = hits.filter((h) => h.item && h.item.id && !known.has(h.item.id));
  // 2026-12-15：近重复闸。影子读数最高分 1，说明归档里有和现库几乎一样的条目；
  // 只判 id 不一回事——会把同一句话复活成第二条。内容相似 ≥0.9 一律跳过，
  // 更接近社区「冷层回热必须先判重」的做法（MemGPT 冷热分层 / mem0 不重复入池）。
  const textOf = (i) => `${i.scene || ''}\n${i.action || ''}`;
  const dupOf = (it) => store.items.find((i) => overlapScore(bigrams(textOf(i)), bigrams(textOf(it))) >= 0.9) || null;
  const revived = [];
  let skippedDup = 0;
  for (const h of picked) {
    if (dupOf(h.item)) { skippedDup += 1; continue; }
    const item = {
      ...h.item,
      layer: 'candidate',
      weight: 0.4,
      conf: 0.5,
      validAt: at,
      expiredAt: null,
      revivedAt: at,
      revivalCount: (Number(h.item.revivalCount) || 0) + 1,
      lastUsedAt: at
    };
    if (!dryRun) {
      // 每条独立读-写：persist 会在锁内合并别人新增，一次只放一条，避免把整批覆盖掉。
      const store = loadExperiences(stateDir, ecfg);
      if (store.items.some((i) => i.id === item.id)) { known.add(item.id); continue; }
      store.items.push(item);
      const saved = persist(stateDir, store, ecfg, { action: 'revive', id: item.id, note: `archive-revive:${h.score}` });
      if (!saved.ok) continue;
      recordRevival(stateDir, { at, id: item.id, score: h.score, grams: h.grams, from: h.reason, qlen: String(queryText || '').length });
      known.add(item.id);
    }
    revived.push({ id: item.id, score: h.score });
  }
  return { ok: true, matched: hits.length, revived, skippedDup, dryRun };
}
