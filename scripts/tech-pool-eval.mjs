#!/usr/bin/env node
// 技术经验能不能跟话术经验放同一个注入池？（2026-12-13，ADR-0049 第一步）
//
// 背景：注入池 203 条里零技术经验（strategy 22 + candidate 6 + observe 175 全是待人话术），
// 而群里聊的全是代码，于是注入复查命中率长期 0.0%。要做"技术经验可注入"，
// 绕不开一个问题：**混池会不会互相挤掉？**
//
// 这个脚本不碰线上、不改注入，只量三件事：
//   A 组（技术 query = 244 条案例症状原话）：纯技术池 vs 混池的 Recall@5
//   B 组（话术 query = 现有话术条目的 evidence 原话）：纯话术池 vs 混池的 Recall@5
//   混池下技术条目占 top-5 的份额（话术 query 有没有被技术条目挤掉）
//
// 用法：node scripts/tech-pool-eval.mjs [--top=5]
// 结论落 docs/adr/0049，够不够切由 ADR 定线，不由这个脚本自说自话。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { syncItemVectors, readVectorCache, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { bailianEmbed, cosine } from '../src/bailian-api.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const POLICY = path.join(ROOT, 'state', 'experience', 'policy.json');
const args = process.argv.slice(2);
const TOP = Number((args.find((a) => a.startsWith('--top=')) || '').split('=')[1]) || 5;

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
  if (!symptoms.length) return null;
  return { id: String(fm.id || path.basename(file, '.md')).replace(/^["']|["']$/g, ''), title, query: symptoms[0] };
}

const cases = fs.readdirSync(CASES).filter((f) => f.endsWith('.md')).map((f) => parseCase(path.join(CASES, f))).filter(Boolean);
if (!cases.length) { console.error('没找到案例'); process.exit(1); }

// 现网话术池：只取实际会进注入的层（strategy + candidate），observe 本来就不注入
let live = [];
try {
  const d = JSON.parse(fs.readFileSync(POLICY, 'utf8'));
  live = (d.items || []).filter((i) => ['strategy', 'candidate'].includes(i.layer));
} catch { console.error('读不到 policy.json'); process.exit(1); }
if (!live.length) { console.error('话术池为空'); process.exit(1); }

async function runPool(label, items, queries, goldOf, expectTag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-pool-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const at = Date.now();
  const pers = items.map((it, i) => ({
    id: String(i), scene: it.scene, action: it.action || '见案例库', outcome: 'good',
    layer: 'strategy', weight: 0.6, conf: 0.5, hitCount: 0, createdAt: at, lastUsedAt: at,
    source: { kind: 'file', ref: it.tag, trust: 0.5 }, tag: it.tag
  }));
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: at, items: pers }), 'utf8');
  const sem = { ...SEMANTIC_DEFAULTS, maxPerRun: 600 };
  await syncItemVectors(dir, { items: pers, sem, log: () => {} });
  const cache = readVectorCache(dir);
  if (Object.keys(cache.items || {}).length < pers.length) { console.error(`${label} 向量不全`); fs.rmSync(dir, { recursive: true, force: true }); return null; }
  let hits = 0; let mrr = 0; let topShare = 0; let n = 0;
  const tagByItem = new Map(pers.map((p) => [p.id, p.tag]));
  for (const q of queries) {
    const r = await bailianEmbed({ input: [q.text], model: sem.model, dimensions: sem.dim, timeoutMs: 8000 });
    if (!r?.vectors?.[0]) continue;
    const qv = r.vectors[0];
    const boost = new Map(); const admit = new Set();
    for (const p of pers) {
      const cur = cache.items[p.id]; if (!cur || !Array.isArray(cur.v)) continue;
      const co = cosine(qv, cur.v);
      if (!(co > 0)) continue;
      boost.set(p.id, co * sem.weight);
      if (co >= sem.admitGate) admit.add(p.id);
    }
    const found = recallExperiences(dir, q.text, { limit: TOP, rankBoost: boost, admitExtra: admit });
    n++;
    const idx = found.findIndex((it) => it.tag === goldOf(q));
    if (idx >= 0) { hits++; mrr += 1 / (idx + 1); }
    topShare += found.filter((it) => String(tagByItem.get(it.id) || '').startsWith(expectTag)).length;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { label, n, recall: hits / Math.max(1, n), mrr: mrr / Math.max(1, n), share: topShare / Math.max(1, n * TOP) };
}

const techItems = cases.map((c) => ({ scene: c.title, action: '见案例库', tag: `case:${c.id}` }));
const techQueries = cases.map((c) => ({ text: c.query, id: c.id }));
const goldTech = (q) => `case:${q.id}`;

// 话术 query：优先用 evidence 原话（那才是当时对方说的话），没有就退回 scene
const chatQueries = live.filter((i) => String(i.evidence || '').trim()).map((i) => ({ text: String(i.evidence), id: i.id }));
const goldChat = (q) => `live:${q.id}`;
const chatItems = live.map((i) => ({ scene: i.scene, action: i.action, tag: `live:${i.id}` }));
const mixed = [...techItems, ...chatItems];

console.log(`语料：技术 ${techItems.length} 条 / 话术 ${chatItems.length} 条 / 话术带 evidence 原话 ${chatQueries.length} 条 · 口径 Recall@${TOP}`);

const a1 = await runPool('A1 纯技术池·技术query', techItems, techQueries, goldTech, 'case:');
const a2 = await runPool('A2 混池·技术query', mixed, techQueries, goldTech, 'case:');
if (a1 && a2) console.log(`A 技术query：纯池 Recall ${a1.recall.toFixed(4)} / MRR ${a1.mrr.toFixed(4)} → 混池 ${a2.recall.toFixed(4)} / ${a2.mrr.toFixed(4)}（技术条目占 top-${TOP} ${(a2.share * 100).toFixed(1)}%）`);

const b1 = await runPool('B1 纯话术池·话术query', chatItems, chatQueries, goldChat, 'live:');
const b2 = await runPool('B2 混池·话术query', mixed, chatQueries, goldChat, 'live:');
if (b1 && b2) console.log(`B 话术query：纯池 Recall ${b1.recall.toFixed(4)} / MRR ${b1.mrr.toFixed(4)} → 混池 ${b2.recall.toFixed(4)} / ${b2.mrr.toFixed(4)}（话术条目占 top-${TOP} ${(b2.share * 100).toFixed(1)}%）`);
