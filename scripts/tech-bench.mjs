#!/usr/bin/env node
// 技术检索的离线基准（2026-12-13，ADR-0050）
//
// 为什么要有：`tech-recall` 是给改码/排障 agent 的入口，但它的质量此前只有两个手测例子
// （0.744 / 0.792），不能当"能用"的证据。这里拿 235 条池内案例的 symptom 原话当 query，
// 量 top-1 / top-3 是否命中自己——这是"口语换说法能不能找回同一篇复盘"的机械判据。
//
// 为什么能进 verify：查询向量一次算完落盘（`state/experience/vectors-tech-query.json`），
// 之后每次评估只用缓存，离线、零 token、毫秒级。没有缓存时步骤 SKIP，不会在干净检出里红。
//
// 用法：
//   node scripts/tech-bench.mjs --vectors   先建（或补齐）查询向量缓存（要联网、一次性）
//   node scripts/tech-bench.mjs             对比基线（top-1 / top-3 / MRR）
//   node scripts/tech-bench.mjs --update    写基线 docs/tech-bench-baseline.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'js-yaml';
import { cosine, bailianEmbed } from '../src/bailian-api.js';
import { SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const POOL = path.join(ROOT, 'state', 'experience', 'tech-policy.json');
const POOL_V = path.join(ROOT, 'state', 'experience', 'vectors-tech.json');
const QV = path.join(ROOT, 'state', 'experience', 'vectors-tech-query.json');
const BASE = path.join(ROOT, 'docs', 'tech-bench-baseline.json');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');

const h = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

function symptomOf(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return '';
  let fm = {};
  try { fm = yaml.load(m[1]) || {}; } catch { return ''; }
  const s = Array.isArray(fm.symptom) ? fm.symptom[0] : fm.symptom;
  return String(s || '').trim();
}

if (!fs.existsSync(POOL) || !fs.existsSync(POOL_V)) {
  console.log('[tech-bench] 没有技术池或池向量（先跑 tech-sync.mjs + tech-shadow.mjs）——SKIP');
  process.exit(0);
}
const pool = JSON.parse(fs.readFileSync(POOL, 'utf8')).items || [];
const poolVec = JSON.parse(fs.readFileSync(POOL_V, 'utf8')).items || {};

// 只评池内案例：9 篇纯叙述型没入池，它们本来就不该被检索到
const queries = [];
for (const it of pool) {
  const f = path.join(CASES, `${it.caseId}.md`);
  if (!fs.existsSync(f)) continue;
  const s = symptomOf(f);
  if (s.length < 4) continue;
  queries.push({ id: it.id, text: s });
}

if (args.includes('--vectors')) {
  let cache = { items: {} };
  try { cache = JSON.parse(fs.readFileSync(QV, 'utf8')); } catch { /* 首建 */ }
  cache.items ||= {};
  const need = queries.filter((q) => !cache.items[h(q.text)]);
  let done = 0;
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map((q) => q.text), model: SEMANTIC_DEFAULTS.model, dimensions: SEMANTIC_DEFAULTS.dim, timeoutMs: 8000 });
    if (!r?.vectors) { console.error('[tech-bench] 建查询向量失败'); process.exit(1); }
    batch.forEach((q, k) => { cache.items[h(q.text)] = r.vectors[k]; });
    done += batch.length;
  }
  cache.model = SEMANTIC_DEFAULTS.model;
  fs.mkdirSync(path.dirname(QV), { recursive: true });
  fs.writeFileSync(QV, JSON.stringify(cache), 'utf8');
  console.log(`[tech-bench] 查询向量 +${done}（共 ${Object.keys(cache.items).length}）`);
  process.exit(0);
}

let qc = null;
try { qc = JSON.parse(fs.readFileSync(QV, 'utf8')); } catch { /* 没有缓存 */ }
if (!qc?.items || Object.keys(qc.items).length < queries.length * 0.9) {
  console.log('[tech-bench] 查询向量缓存不完整（先跑 --vectors）——SKIP');
  process.exit(0);
}

const vecs = pool.map((it) => ({ id: it.id, v: poolVec[it.id]?.v })).filter((x) => Array.isArray(x.v));
let n = 0; let top1 = 0; let top3 = 0; let mrr = 0;
const misses = [];
for (const q of queries) {
  const qv = qc.items[h(q.text)];
  if (!qv) continue;
  n++;
  const ranked = vecs.map((x) => ({ id: x.id, cos: cosine(qv, x.v) })).sort((a, b) => b.cos - a.cos);
  const idx = ranked.slice(0, 3).findIndex((x) => x.id === q.id);
  if (idx === 0) top1++;
  if (idx >= 0) { top3++; mrr += 1 / (idx + 1); }
  else if (misses.length < 6) misses.push({ query: q.text, cos: ranked[0]?.cos });
}

const result = {
  at: new Date().toISOString().slice(0, 10),
  pool: vecs.length,
  queries: n,
  top1: Number((top1 / n).toFixed(4)),
  top3: Number((top3 / n).toFixed(4)),
  mrr: Number((mrr / n).toFixed(4))
};

console.log(`[tech-bench] 池 ${vecs.length} 条 · 查询 ${n} 条（池内案例 symptom 原话）`);
console.log(`  top-1 命中 ${result.top1} · top-3 命中 ${result.top3} · MRR ${result.mrr}`);
if (misses.length) console.log(`  漏召回示例数 ${misses.length}（只报条数，不贴原文）`);

if (args.includes('--update')) {
  fs.writeFileSync(BASE, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`[tech-bench] 已写基线 ${path.relative(ROOT, BASE)}`);
} else if (fs.existsSync(BASE)) {
  const b = JSON.parse(fs.readFileSync(BASE, 'utf8'));
  const d = (k, min) => {
    const diff = result[k] - b[k];
    const bad = diff < -min;
    return `${bad ? '✗' : '✓'} ${k} ${b[k]} → ${result[k]}（${diff >= 0 ? '+' : ''}${diff.toFixed(4)}）`;
  };
  console.log(`  对比基线（${b.at}）：${d('top1', 0.01)} · ${d('top3', 0.01)} · ${d('mrr', 0.01)}`);
  if (result.top1 < b.top1 - 0.01 || result.top3 < b.top3 - 0.01) {
    console.log('  [tech-bench] 检索质量跌破基线（top1/top3 各允许 ±0.01 抖动）');
    process.exit(1);
  }
} else {
  console.log('  还没有基线（先跑 --update）');
}
