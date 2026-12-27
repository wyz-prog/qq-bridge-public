// 标注评估：用人工判定的 42 对，比较单阈值 / 双判据组合的 P/R/F1。
// 判据定义（先定死再标，避免看分下菜）：
//   同族 = 两条描述同一类处境，且应对属同一策略；合并成一条更概括的经验不丢关键信息。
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
const pairs = [];
for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++) pairs.push({ i, j, c: cos(C[i], C[j]) });
pairs.sort((a, b) => b.c - a.c);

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

// 人工判定（1=同族，0=非同族），顺序与导出一致
const LABELS = [
  // A 12 条
  0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1,
  // B 20 条
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0,
  // C 10 条
  1, 0, 1, 0, 0, 0, 0, 0, 0, 0,
];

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

const labs = JSON.parse(fs.readFileSync(`${sd}/labels.json`, 'utf8')).items;
const rows = sample.map((p, k) => {
  const la = labs[obs[p.i].id] || {}, lb = labs[obs[p.j].id] || {};
  return {
    cos: p.c,
    y: LABELS[k],
    act: ov(obs[p.i].action, obs[p.j].action),
    scn: ov(obs[p.i].scene, obs[p.j].scene),
    sit: !!la.sit && la.sit === lb.sit,
    resp: !!la.resp && la.resp === lb.resp,
  };
});

const prf = (pred) => {
  let tp = 0, fp = 0, fn = 0;
  for (const r of rows) {
    if (pred(r) && r.y) tp++;
    else if (pred(r) && !r.y) fp++;
    else if (!pred(r) && r.y) fn++;
  }
  const P = tp + fp ? tp / (tp + fp) : 0;
  const R = tp + fn ? tp / (tp + fn) : 0;
  return { tp, fp, fn, P, R, F1: P + R ? (2 * P * R) / (P + R) : 0 };
};
const show = (name, m) => console.log(`${name.padEnd(26)} P=${m.P.toFixed(3)} R=${m.R.toFixed(3)} F1=${m.F1.toFixed(3)} (TP${m.tp}/FP${m.fp}/FN${m.fn})`);

console.log(`样本 ${rows.length} 对，正 ${rows.filter((r) => r.y).length} / 负 ${rows.filter((r) => !r.y).length}`);
const P = (r) => r.y, N = (r) => !r.y;
const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
console.log(`同族 cos 中位 ${med(rows.filter(P).map((r) => r.cos)).toFixed(3)} · 非同族 cos 中位 ${med(rows.filter(N).map((r) => r.cos)).toFixed(3)}`);
console.log(`同族 actOv 中位 ${med(rows.filter(P).map((r) => r.act)).toFixed(3)} · 非同族 actOv 中位 ${med(rows.filter(N).map((r) => r.act)).toFixed(3)}`);
console.log('--- 单余弦阈值 ---');
for (const t of [0.25, 0.3, 0.32, 0.35, 0.38, 0.4, 0.45]) show(`cos>=${t}`, prf((r) => r.cos >= t));
console.log('--- 余弦 + 动作词重叠 ---');
for (const t of [0.3, 0.35]) for (const a of [0.1, 0.2, 0.3]) show(`cos>=${t} & act>=${a}`, prf((r) => r.cos >= t && r.act >= a));
console.log('--- 仅动作词重叠 ---');
for (const a of [0.2, 0.3, 0.4]) show(`act>=${a}`, prf((r) => r.act >= a));
console.log('--- 场景词重叠 ---');
for (const s of [0.1, 0.2, 0.3]) show(`scn>=${s}`, prf((r) => r.scn >= s));
console.log('--- 余弦宽筛 + 特征细判（两段式）---');
for (const t of [0.3, 0.35]) {
  show(`cos>=${t} & (act>=.1|scn>=.2)`, prf((r) => r.cos >= t && (r.act >= 0.1 || r.scn >= 0.2)));
  show(`cos>=${t} & (act>=.2|scn>=.3)`, prf((r) => r.cos >= t && (r.act >= 0.2 || r.scn >= 0.3)));
  show(`cos>=${t} & (act>=.1|scn>=.3)`, prf((r) => r.cos >= t && (r.act >= 0.1 || r.scn >= 0.3)));
}
console.log('--- LLM 结构化标签（A-MEM 式 note 属性）---');
show('同 sit 且同 resp', prf((r) => r.sit && r.resp));
show('同 sit 或 同 resp', prf((r) => r.sit || r.resp));
show('仅同 sit', prf((r) => r.sit));
show('仅同 resp', prf((r) => r.resp));
console.log('--- 余弦宽筛 + 标签细判 ---');
for (const t of [0.25, 0.3, 0.35]) {
  show(`cos>=${t} & 同sit & 同resp`, prf((r) => r.cos >= t && r.sit && r.resp));
  show(`cos>=${t} & 同sit`, prf((r) => r.cos >= t && r.sit));
  show(`cos>=${t} & (同sit|同resp)`, prf((r) => r.cos >= t && (r.sit || r.resp)));
}
console.log('--- 细判的区分力（只看 cos>=0.35 的 26 对候选中）---');
const cand = rows.filter((r) => r.cos >= 0.35);
console.log(`候选 ${cand.length} 对，正 ${cand.filter(P).length} / 负 ${cand.filter(N).length}`);
for (const r of cand) console.log(`  y=${r.y} cos=${r.cos.toFixed(3)} act=${r.act.toFixed(2)} scn=${r.scn.toFixed(2)}`);
