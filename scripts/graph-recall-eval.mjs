#!/usr/bin/env node
// 图接召回前的一步：先在**线上形态**上量出增量，再决定接不接（2026-12-13，ADR-0048）。
//
// 为什么不能拿 graph-shadow 的 48% 直接当依据：那个口径是「案例标题 bigram top-5」，
// 而线上注入侧走的是场景语义召回（Recall@5 0.60）。图相对 title 字面有优势（18%→48%），
// 不等于相对语义通道有优势——两个分母不一样，拿 48% 去抵 18% 是换了把尺子。
//
// 这个脚本只做一件事：同一批 244 条案例、同一套语义通道，只在**种子条目**的图邻域上
// 加一点分，看 Recall@5 / MRR 是涨还是跌。跌了就不接（诚实记成负收益）。
//
// 用法：node scripts/graph-recall-eval.mjs [--bonus=0.05,0.1] [--seed=3] [--top=5]
// 不写任何线上账本（临时库 + recallExperiences 不传 via）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { DatabaseSync } from 'node:sqlite';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { syncItemVectors, readVectorCache, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { bailianEmbed, cosine } from '../src/bailian-api.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const GRAPH = path.join(ROOT, 'state', 'graph.db');
const args = process.argv.slice(2);
const num = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? Number(hit.slice(n.length + 3)) : d;
};
const TOP = num('top', 5);
const SEED = num('seed', 3);
const BONUSES = String(args.find((a) => a.startsWith('--bonus=')) || '').slice(8).split(',').filter(Boolean).map(Number);
const BONUSES_USE = BONUSES.length ? BONUSES : [0.05, 0.1, 0.15];
const TECH_KINDS = ['file', 'cmd', 'tool', 'project'];

function parseCase(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  let fm;
  try { fm = yaml.load(m[1]) || {}; } catch { return null; }
  const title = String(fm.title || '').replace(/^["']|["']$/g, '').trim();
  if (!title) return null;
  let symptoms = Array.isArray(fm.symptom)
    ? fm.symptom.map((s) => String(s).trim()).filter(Boolean)
    : (typeof fm.symptom === 'string' && fm.symptom.trim() ? [fm.symptom.trim()] : []);
  if (!symptoms.length) {
    const body = raw.slice(m[0].length).split(/\r?\n/);
    const i = body.findIndex((l) => /^#{1,3}\s*症状/.test(l));
    if (i >= 0) {
      const buf = [];
      for (let j = i + 1; j < body.length; j++) {
        if (/^#{1,3}\s/.test(body[j])) break;
        buf.push(body[j]);
      }
      const text = buf.join(' ').replace(/\s+/g, ' ').trim();
      const q = text.match(/[「"“]([^」"”]{4,40})[」"”]/);
      const s = (q ? q[1] : text.slice(0, 40)).trim();
      if (s) symptoms = [s];
    }
  }
  if (!symptoms.length) return null;
  return { id: String(fm.id || path.basename(file, '.md')).replace(/^["']|["']$/g, ''), title, query: symptoms[0] };
}

const cases = fs.readdirSync(CASES).filter((f) => f.endsWith('.md')).map((f) => parseCase(path.join(CASES, f))).filter(Boolean);
if (!cases.length) { console.error('没找到案例'); process.exit(1); }
if (!fs.existsSync(GRAPH)) { console.error('还没有 state/graph.db'); process.exit(1); }

// 图里的 item_id 是 `case:<文件名不带 .md>`（与 graph-extract 一致），案例 id 不带前缀，这里补上。
const gk = (caseId) => `case:${caseId}`;
const db = new DatabaseSync(GRAPH, { readOnly: true });
const techBy = new Map();
for (const r of db.prepare(`SELECT ie.item_id id, ie.entity_key k FROM item_entity ie
  JOIN entity e ON e.key = ie.entity_key WHERE e.kind IN (${TECH_KINDS.map(() => '?').join(',')})`).all(...TECH_KINDS)) {
  if (!techBy.has(r.id)) techBy.set(r.id, new Set());
  techBy.get(r.id).add(r.k);
}
db.close();

// 建临时库：一条案例 = 一条经验，id 用序号，caseId 带回原案例 id（与 memory-bench 同构）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-recall-'));
fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
const at = Date.now();
const items = cases.map((c, i) => ({
  id: `${i}`, scene: c.title, action: '见案例库', outcome: 'good', layer: 'strategy',
  weight: 0.6, conf: 0.5, hitCount: 0, createdAt: at, lastUsedAt: at,
  source: { kind: 'file', ref: `knowledge-base/cases/${c.id}`, trust: 0.5 }, caseId: c.id
}));
fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: at, items }), 'utf8');
const caseToItem = new Map(items.map((it) => [it.caseId, it.id]));

const sem = { ...SEMANTIC_DEFAULTS, maxPerRun: 400 };
await syncItemVectors(dir, { items, sem, log: () => {} });
const cache = readVectorCache(dir);
const have = Object.keys(cache.items || {}).length;
if (have < cases.length) { console.error(`向量只建了 ${have}/${cases.length}，先查百炼`); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); }

// 查询向量一次算完（每条 query 一批，避免重复花钱）
const qv = new Map();
for (let i = 0; i < cases.length; i += 10) {
  const batch = cases.slice(i, i + 10);
  const r = await bailianEmbed({ input: batch.map((c) => c.query), model: sem.model, dimensions: sem.dim, timeoutMs: 8000 });
  if (!r?.vectors) { console.error('查询向量失败'); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); }
  batch.forEach((c, k) => qv.set(c.id, r.vectors[k]));
}

/** 图上取邻居：与 seed 共享 ≥2 个技术实体，按共享数排。 */
function graphNeighbors(seedCaseIds) {
  const keys = new Set();
  for (const id of seedCaseIds) for (const k of (techBy.get(gk(id)) || [])) keys.add(k);
  const score = new Map();
  for (const [id, ks] of techBy) {
    if (seedCaseIds.includes(id.replace(/^case:/, ''))) continue;
    let n = 0;
    for (const k of keys) if (ks.has(k)) n++;
    if (n >= 2) score.set(id.replace(/^case:/, ''), n);
  }
  return score;
}

const rows = [];
// 口径 A：纯语义（= 线上现状）
let hA = 0, mA = 0, goldAdj = 0;
for (const c of cases) {
  const v = qv.get(c.id);
  const boost = new Map(); const admit = new Set();
  for (const it of items) {
    const cur = cache.items[it.id]; if (!cur || !Array.isArray(cur.v)) continue;
    const co = cosine(v, cur.v);
    if (!(co > 0)) continue;
    boost.set(it.id, co * sem.weight);
    if (co >= sem.admitGate) admit.add(it.id);
  }
  const found = recallExperiences(dir, c.query, { limit: TOP, rankBoost: boost, admitExtra: admit });
  const idx = found.findIndex((it) => it.caseId === c.id);
  if (idx >= 0) { hA++; mA += 1 / (idx + 1); }
  // 诊断：gold 本身在不在种子的图邻域里。不在 → 图连不上，加多少分都白搭；
  // 在但没中 → 是准入闸挡着（rankBoost 只改排序、不放行），那才是该改的地方。
  if (idx < 0 && graphNeighbors(found.slice(0, SEED).map((it) => it.caseId)).has(c.id)) goldAdj++;
  rows.push({ c, boost, admit, seed: found.map((it) => it.caseId), base: idx });
}

console.log(`图诊断：基线漏召回的 ${cases.length - hA} 条里，gold 落在种子图邻域的 ${goldAdj} 条（其余是图连不上）`);

// 口径 B：语义 + 图邻域加成（种子 = 纯语义 top-SEED）
for (const bonus of BONUSES_USE) {
  let hB = 0, mB = 0, pulled = 0;
  for (const r of rows) {
    const seeds = r.seed.slice(0, SEED);
    const nb = graphNeighbors(seeds);
    const extra = new Map();
    for (const [caseId, n] of nb) {
      const iid = caseToItem.get(caseId);
      if (!iid) continue;
      extra.set(iid, bonus * Math.min(3, n) / 3); // 共享越多给得越多，封顶 1 档
    }
    const boost = new Map(r.boost);
    for (const [id, b] of extra) boost.set(id, (boost.get(id) || 0) + b);
    const found = recallExperiences(dir, r.c.query, { limit: TOP, rankBoost: boost, admitExtra: r.admit });
    const idx = found.findIndex((it) => it.caseId === r.c.id);
    if (idx >= 0) { hB++; mB += 1 / (idx + 1); }
    // 「图把你捞进来」= 基线没中、加了图分之后中了
    if (r.base < 0 && idx >= 0) pulled++;
  }
  console.log(`bonus=${bonus} seed=${SEED} → Recall@${TOP} ${(hB / cases.length).toFixed(4)}（基线 ${(hA / cases.length).toFixed(4)}）· MRR ${(mB / cases.length).toFixed(4)}（基线 ${(mA / cases.length).toFixed(4)}）· 图捞回 ${pulled} 条（基线漏、加图后中）`);
}

fs.rmSync(dir, { recursive: true, force: true });

