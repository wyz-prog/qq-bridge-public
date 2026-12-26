// 影子档：只算「哪些 observe 可并成同族组」，不改库、不合并、不动分层。
// 判据两段式（社区 ER 的 Filtering-Verification）：
//   段一 去中心化余弦 >= 0.35 召回候选对
//   段二 动作词重叠 >= 0.1 或 场景词重叠 >= 0.2 细判（标注集 42 对上 P=1.000 / R=0.643）
// 用法：node scripts/memory-merge-shadow.mjs [--show]
import fs from 'node:fs';

const sd = 'state/experience';
const pol = JSON.parse(fs.readFileSync(`${sd}/policy.json`, 'utf8'));
const v = JSON.parse(fs.readFileSync(`${sd}/vectors.json`, 'utf8'));
const obs = pol.items.filter((i) => (i.layer || 'strategy') === 'observe' && v.items[i.id]?.v);
const X = obs.map((o) => v.items[o.id].v);
const d = X[0].length;
const mean = new Array(d).fill(0);
for (const x of X) for (let i = 0; i < d; i++) mean[i] += x[i];
for (let i = 0; i < d; i++) mean[i] /= X.length;
const C = X.map((x) => x.map((val, i) => val - mean[i]));
const cos = (a, b) => {
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return s / Math.sqrt(na * nb);
};
const bigrams = (t) => {
  const raw = String(t || '').toLowerCase();
  const out = new Set();
  const han = raw.replace(/[^\p{Script=Han}]+/gu, ' ');
  for (const seg of han.split(' ')) { for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2)); if (seg.length === 1) out.add(seg); }
  for (const m of raw.matchAll(/[a-z0-9][a-z0-9_.:#-]*/g)) if (m[0].length >= 2) out.add(m[0]);
  return out;
};
const ov = (a, b) => {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size);
};

const edges = [];
for (let i = 0; i < C.length; i++) {
  for (let j = i + 1; j < C.length; j++) {
    const c = cos(C[i], C[j]);
    if (c < 0.35) continue;
    const a = ov(obs[i].action, obs[j].action);
    const s = ov(obs[i].scene, obs[j].scene);
    if (a >= 0.1 || s >= 0.2) edges.push({ i, j, cos: Number(c.toFixed(3)), act: Number(a.toFixed(2)), scn: Number(s.toFixed(2)) });
  }
}

// 成簇用 complete-linkage：簇内任意两点都必须过线。
// 单链（并查集）会因链式传递雪崩成巨型簇（实测 60 条 / 32 条两组），不可用于合并。
const edgeMap = new Map();
for (const e of edges) { edgeMap.set(`${e.i}|${e.j}`, e); edgeMap.set(`${e.j}|${e.i}`, e); }
const linked = (a, b) => edgeMap.has(`${a}|${b}`);

const clusters = [];
edges.sort((a, b) => b.cos - a.cos);
const home = new Map();
for (const e of edges) {
  const { i, j } = e;
  const ci = home.get(i), cj = home.get(j);
  if (ci === undefined && cj === undefined) {
    const c = [i, j];
    clusters.push(c);
    home.set(i, c); home.set(j, c);
  } else if (ci !== undefined && cj === undefined) {
    if (ci.every((x) => linked(x, j))) { ci.push(j); home.set(j, ci); }
  } else if (ci === undefined && cj !== undefined) {
    if (cj.every((x) => linked(x, i))) { cj.push(i); home.set(i, cj); }
  } else if (ci !== cj) {
    const ok = ci.every((x) => cj.every((y) => linked(x, y)));
    if (ok) { for (const x of cj) { ci.push(x); home.set(x, ci); } }
  }
}
const gl = clusters.filter((g) => g.length >= 2);
gl.sort((a, b) => b.length - a.length);

const sizes = {};
for (const g of gl) sizes[g.length] = (sizes[g.length] || 0) + 1;
const covered = gl.reduce((n, g) => n + g.length, 0);

const report = {
  at: new Date().toISOString(),
  observe: obs.length,
  candidatePairs: edges.length,
  groups: gl.length,
  sizeDist: sizes,
  coveredItems: covered,
  coverRate: Number((covered / obs.length).toFixed(3)),
  willPromoteGroups: gl.filter((g) => g.length >= 2).length,
  items: gl.map((g) => ({ size: g.length, ids: g.map((k) => obs[k].id), cosMax: Math.max(...edges.filter((e) => g.includes(e.i) && g.includes(e.j)).map((e) => e.cos)) })),
};
fs.writeFileSync(`${sd}/merge-shadow.json`, JSON.stringify(report, null, 1), 'utf8');

console.log(`observe ${report.observe} 条 · 细判后候选对 ${report.candidatePairs} 对`);
console.log(`可成组 ${report.groups} 组 · 覆盖 ${report.coveredItems} 条（${(report.coverRate * 100).toFixed(1)}%）· 组大小分布 ${JSON.stringify(sizes)}`);
console.log(`按 promoteFamilyCount=2 口径，可晋升组数 ${report.willPromoteGroups}`);
if (process.argv.includes('--show')) {
  for (const it of report.items.slice(0, 12)) console.log(`  [${it.size}条] ${it.ids.map((x) => x.slice(0, 6)).join(' ')}`);
}
