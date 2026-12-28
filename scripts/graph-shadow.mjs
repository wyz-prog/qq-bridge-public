#!/usr/bin/env node
// 图影子评估（2026-12-13，ADR-0046）：只读，不参与召回。回答一个问题——
// 图能不能捞到"字面捞不到"的相关条目？捞不到就别进召回。
//
// 用法：node scripts/graph-shadow.mjs [--state=<dir>] [--sample=40] [--k=5]
//
// 口径（写清楚才不算自欺）：
//   · 真相关 = 两篇共享 **≥2 个技术实体**（file/cmd/tool/project 专名），不看标题像不像。
//     为什么不用标题相似度：案例标题是具体事故（"复读闸门跨轮死锁" vs "重启抖动"），
//     真正同源的是同一条文件/命令/库，标题天然不像。
//   · 字面通道 = 用 title bigram 取 top-k（与线上字面通道同构），看其中几篇真相关。
//   · 图通道 = 沿技术实体 1 跳取 top-k，看其中几篇真相关。
//   · 图独有贡献 = 图捞到、字面没捞到、且真相关。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const STATE = flag('state', path.join(ROOT, 'state'));
const SAMPLE = Math.max(5, Number(flag('sample', 40)) || 40);
const K = Math.max(1, Number(flag('k', 5)) || 5);
const TECH_KINDS = ['file', 'cmd', 'tool', 'project'];

const bigrams = (s) => {
  const t = String(s || '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};

function loadCases() {
  const dir = path.join(ROOT, 'knowledge-base', 'cases');
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md'))) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
    const title = ((fm.match(/^title:\s*(.+)$/m) || [])[1] || f).trim();
    out.push({ id: `case:${f.replace(/\.md$/, '')}`, title, big: bigrams(title) });
  }
  return out;
}

const dbPath = path.join(STATE, 'graph.db');
if (!fs.existsSync(dbPath)) { console.log('还没有 state/graph.db——先跑 node scripts/graph-extract.mjs'); process.exit(0); }
const db = new DatabaseSync(dbPath, { readOnly: true });
const stats = (sql) => Number(db.prepare(sql).get()?.n || 0);
const entities = stats('SELECT COUNT(*) AS n FROM entity');
const edges = stats('SELECT COUNT(*) AS n FROM edge WHERE invalid_at IS NULL');
const inGraph = stats('SELECT COUNT(DISTINCT item_id) AS n FROM item_entity');

// item → 技术实体集合（一次性读进内存；1300 实体规模不值当反复查）
const techByItem = new Map();
for (const r of db.prepare(`SELECT ie.item_id id, ie.entity_key k FROM item_entity ie
  JOIN entity e ON e.key = ie.entity_key WHERE e.kind IN (${TECH_KINDS.map(() => '?').join(',')})`).all(...TECH_KINDS)) {
  if (!techByItem.has(r.id)) techByItem.set(r.id, new Set());
  techByItem.get(r.id).add(r.k);
}
const shared = (a, b) => {
  const A = techByItem.get(a); const B = techByItem.get(b);
  if (!A || !B) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n;
};

const cases = loadCases();
const step = Math.max(1, Math.floor(cases.length / SAMPLE));
const sample = cases.filter((_, i) => i % step === 0).slice(0, SAMPLE);

let litRel = 0; let graphRel = 0; let graphOnly = 0; let isolated = 0;
for (const c of cases.length ? sample : []) {
  const literal = cases.filter((x) => x.id !== c.id)
    .map((x) => ({ id: x.id, s: (() => {
      const A = c.big; const B = x.big;
      if (!A.size || !B.size) return 0;
      let hit = 0;
      for (const t of A) if (B.has(t)) hit++;
      return hit / (A.size + B.size - hit);
    })() }))
    .sort((a, b) => b.s - a.s).slice(0, K).map((x) => x.id);

  const neighbors = [...(techByItem.get(c.id) || [])].length
    ? [...sharedIds(c.id)].slice(0, K)
    : [];
  if (!neighbors.length) isolated += 1;

  const litHit = literal.filter((id) => shared(c.id, id) >= 2);
  const gHit = neighbors.filter((id) => shared(c.id, id) >= 2);
  if (litHit.length) litRel += 1;
  if (gHit.length) graphRel += 1;
  graphOnly += gHit.filter((id) => !literal.includes(id)).length;
}

function sharedIds(itemId) {
  const keys = techByItem.get(itemId);
  if (!keys || !keys.size) return [];
  const rank = [];
  for (const [id, ks] of techByItem) {
    if (id === itemId) continue;
    let n = 0;
    for (const k of keys) if (ks.has(k)) n++;
    if (n >= 2) rank.push([id, n]);
  }
  return rank.sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

const n = sample.length || 1;
console.log(`图影子评估 · ${dbPath}`);
console.log(`图规模：${entities} 实体 · ${edges} 边 · ${inGraph} 条知识入图（案例库 ${cases.length} 篇）`);
console.log(`抽样 ${n} 篇 · 字面 top-${K} 捞到真相关 ${litRel} 篇（${Math.round((litRel / n) * 100)}%）· 图 top-${K} ${graphRel} 篇（${Math.round((graphRel / n) * 100)}%）`);
console.log(`图独有贡献：${graphOnly} 条（字面没捞到、图捞到、且共享≥2 技术实体）`);
console.log(`图里连不出去的：${isolated} 篇（${Math.round((isolated / n) * 100)}%）`);
if (inGraph < cases.length * 0.5) console.log(`⚠ 只有 ${inGraph}/${cases.length} 篇入图，结论还不能代表全量——先把 graph-extract 跑完`);
db.close();