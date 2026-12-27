#!/usr/bin/env node
// 从标注集构建语义样例库（2026-11-26）——node scripts/build-affinity-sample-index.mjs
//
// 样例库就是「分类器」：每条带标签的真实语料 + 它的向量。判定时拿新句子去比近邻。
// 只收**两模型一致**的标注（单模型标注会把它的偏见固化进索引）。
import fs from 'node:fs';
import path from 'node:path';
import { createAffinitySemanticJudge, resolveSemanticConfig } from '../src/affinity/affinity-semantic.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = path.join(ROOT, 'data', 'affinity-eval', 'eval-labeled.jsonl');
const argOfEarly = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = argOfEarly('--out', path.join(ROOT, 'data', 'affinity-eval', 'sample-index.json'));

const rows = fs.existsSync(IN)
  ? fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  : [];
if (!rows.length) { console.log('NO_EVAL_SET'); process.exit(1); }

const scfg = resolveSemanticConfig({});
const judge = createAffinitySemanticJudge({ config: scfg, log: (m) => console.error(m) });

// --split even|odd|all：留出法。建库只取一半，另一半当「没见过的」评测集，
// 避免拿训练集内数字自欺（样例库和评测集同源时近邻必然很准）。
const argOf = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const SPLIT = argOf('--split', 'all');
const idxOf = (id) => Number(String(id).replace(/\D/g, '')) || 0;

const byLabel = new Map();
for (const r of rows) {
  // 收所有**有标签**的条目（六分类分歧的也算——它们在「是不是骂」上大多一致，
  // 而样例库要覆盖的就是 playful/other 这两大类）。
  if (!r.label) continue;
  if (SPLIT !== 'all') {
    const parity = idxOf(r.id) % 2 === 0 ? 'even' : 'odd';
    if (parity !== SPLIT) continue;
  }
  const label = r.label === 'non-attack' ? 'non-attack' : r.label;
  if (!byLabel.has(label)) byLabel.set(label, []);
  byLabel.get(label).push(r);
}
const picked = [];
for (const [label, list] of byLabel) {
  // 每类取样要覆盖不同说话人，避免「学成某个人的口头禅」
  const bySender = new Map();
  for (const r of list) {
    if (!bySender.has(r.sender)) bySender.set(r.sender, []);
    bySender.get(r.sender).push(r);
  }
  const round = [];
  const senders = Array.from(bySender.keys());
  let more = true;
  while (more && round.length < scfg.maxSamplesPerLabel) {
    more = false;
    for (const s of senders) {
      const arr = bySender.get(s);
      if (arr.length) { round.push(arr.shift()); more = true; }
      if (round.length >= scfg.maxSamplesPerLabel) break;
    }
  }
  for (const r of round) picked.push({ id: r.id, label, target: r.target, text: r.text, sender: r.sender });
}
console.log('samples=' + picked.length + ' labels=' + Array.from(byLabel.keys()).map((k) => k + ':' + byLabel.get(k).length).join(' '));

const vectors = await judge.embedBatch(picked.map((p) => p.text));
if (vectors.length !== picked.length) { console.log('EMBED_MISMATCH ' + vectors.length + '/' + picked.length); process.exit(2); }
const samples = picked.map((p, i) => ({ ...p, vector: vectors[i].map((v) => Number(v.toFixed(5))) }));
const index = { version: 1, builtAt: Date.now(), split: SPLIT, model: scfg.embedModel, dimensions: scfg.dimensions, samples };
fs.writeFileSync(OUT, JSON.stringify(index), 'utf8');
console.log('-> ' + OUT + ' (' + Math.round(fs.statSync(OUT).size / 1024) + ' KB)');
