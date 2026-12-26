// 两段式第二段：余弦宽筛出的候选对，交给 LLM 逐对判「是否同族」。
// 依据 A-MEM §3.2 Link Generation：embedding top-k 先召回，再由 LLM 看原文判是否建链。
// 用法：
//   node scripts/memory-pair-judge.mjs --verify     在 42 对人工标注集上验精度
//   node scripts/memory-pair-judge.mjs --apply      对全库 cos>=TH 的候选对判定并落盘
import fs from 'node:fs';
import { bailianChat, extractJsonObject } from '../src/bailian-api.js';

const sd = 'state/experience';
const TH = 0.35;
const VERIFY = process.argv.includes('--verify');
const APPLY = process.argv.includes('--apply');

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
const pairs = [];
for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++) pairs.push({ i, j, c: cos(C[i], C[j]) });
pairs.sort((a, b) => b.c - a.c);

// --verify：复现标注集的 42 对取样顺序，只判其中的候选
let targets;
let LABELS = null;
if (VERIFY) {
  let seed = 20261217;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (arr, k) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, k);
  };
  const top = pick(pairs.slice(0, Math.min(120, pairs.length)), 12);
  const mid = pick(pairs.filter((p) => p.c >= 0.34 && p.c < 0.46), 20);
  const low = pick(pairs.filter((p) => p.c >= 0.10 && p.c < 0.24), 10);
  const sample = [...top, ...mid, ...low];
  LABELS = [0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0];
  targets = sample.map((p, k) => ({ ...p, y: LABELS[k] })).filter((p) => p.c >= TH);
} else {
  targets = pairs.filter((p) => p.c >= TH);
}

const SYSTEM = '你是经验归并审核员。判断两条经验是否属于同一族。同族 = 描述同一类处境，且应对属于同一种策略；合并成一条更概括的经验后不会丢掉任何一方的关键信息。只返回 JSON。';
const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

const out = [];
let fail = 0;
for (const p of targets) {
  const A = obs[p.i], B = obs[p.j];
  const prompt = [
    `A. 处境:${cut(A.scene, 90)} / 应对:${cut(A.action, 70)}`,
    `B. 处境:${cut(B.scene, 90)} / 应对:${cut(B.action, 70)}`,
    '',
    '只返回 JSON：{"same":true 或 false,"why":"12字内"}'
  ].join('\n');
  let same = null;
  for (let attempt = 0; attempt < 2 && same === null; attempt++) {
    let res = null;
    try { res = await bailianChat({ system: SYSTEM, prompt, maxTokens: 120, temperature: 0, timeoutMs: 30000 }); } catch { res = null; }
    if (!res) continue;
    const obj = extractJsonObject(res.text);
    if (obj && typeof obj.same === 'boolean') same = obj.same;
    else if (obj && typeof obj.same === 'string') same = /^(true|yes|是|同)/i.test(obj.same);
  }
  if (same === null) { fail++; continue; }
  out.push({ aId: A.id, bId: B.id, cos: Number(p.c.toFixed(3)), same });
}
console.log(`候选 ${targets.length} 对 · 判定 ${out.length} · 失败 ${fail}`);

if (VERIFY) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const r of out) {
    const y = targets.find((t) => obs[t.i].id === r.aId && obs[t.j].id === r.bId)?.y;
    if (y === undefined) continue;
    if (r.same && y) tp++; else if (r.same && !y) fp++; else if (!r.same && y) fn++; else tn++;
  }
  const P = tp + fp ? tp / (tp + fp) : 0, R = tp + fn ? tp / (tp + fn) : 0;
  console.log(`第二段 LLM 判：P=${P.toFixed(3)} R=${R.toFixed(3)} 混淆 TP${tp}/FP${fp}/FN${fn}/TN${tn}`);
  console.log(`管线整体（段一召回 × 段二）：召回约 ${(R * 0.929).toFixed(3)}，精度 ${P.toFixed(3)}`);
}

if (APPLY) {
  const path = `${sd}/pair-judge.json`;
  fs.writeFileSync(path, JSON.stringify({ at: new Date().toISOString(), th: TH, items: out }, null, 1), 'utf8');
  const yes = out.filter((r) => r.same).length;
  console.log(`已落盘 ${path}：判同族 ${yes} 对 / 判不同族 ${out.length - yes} 对`);
}
