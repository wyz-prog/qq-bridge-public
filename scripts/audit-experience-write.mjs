#!/usr/bin/env node
/**
 * 经验库「写入侧」只读审计（2026-12-12 起）
 *
 * 用途：给记忆九维里的「写入」这一维找实据。只读 state/experience/，
 * 不写库、不动权重、不发消息。可以随时跑。
 *
 * 为什么需要它：写入维度一直是 4.0，但过去只有"写了多少条"这一个数，
 * 说不出"写得好不好"。这个脚本补上四个可量化的信号：
 *   A. 规模与增量（谁在写、写多快）
 *   B. 来源分级（source.kind / trust 是否真的用起来了）
 *   C. 质量信号（空证据 / 低置信 / 缺触发条件 / 从未召回）
 *   D. 出口（observe 能不能凑成族升上去 —— 这一项最容易被忽略：
 *      写得再多，如果永远升不到 candidate/strategy，就等于往草稿箱里堆废纸）
 *
 * 用法：node scripts/audit-experience-write.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const P = path.join(ROOT, 'state', 'experience', 'policy.json');
const A = path.join(ROOT, 'state', 'experience', 'archive.jsonl');

const p = JSON.parse(fs.readFileSync(P, 'utf8'));
const items = p.items || [];
const now = Date.now();
const D30 = 30 * 86400_000;
const pct = (n, d) => (d ? (n / d * 100).toFixed(1) + '%' : '—');

console.log('=== A. 规模与增量 ===');
const recent = items.filter((x) => Number(x.createdAt) >= now - D30);
console.log(`条目总数 ${items.length}；近 30 天新增 ${recent.length}（${pct(recent.length, items.length)}）`);
const byDay = new Map();
for (const x of recent) {
  const d = new Date(Number(x.createdAt)).toLocaleDateString('zh-CN');
  byDay.set(d, (byDay.get(d) || 0) + 1);
}
const topDays = [...byDay.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
console.log(`  写入最多的日子：${topDays.map(([d, n]) => `${d} ${n}条`).join(' · ')}`);
const byLayer = new Map();
for (const x of items) byLayer.set(x.layer || 'none', (byLayer.get(x.layer || 'none') || 0) + 1);
console.log(`  分层：${[...byLayer.entries()].map(([k, n]) => `${k} ${n}`).join(' · ')}`);

console.log('\n=== B. 来源分级 ===');
const kinds = new Map();
for (const x of items) {
  const k = (x.source && x.source.kind) || 'none';
  kinds.set(k, (kinds.get(k) || 0) + 1);
}
for (const [k, n] of [...kinds.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k}: ${n}（${pct(n, items.length)}）`);
}
const unknown = kinds.get('unknown') || 0;
if (unknown === items.length) {
  console.log('  ⚠ 全部 unknown —— 内核的 SOURCE_KINDS 分级没被写入方用上，等于白造');
}
// 来源会话（2026-12-14 深夜）：只报"哪类会话写的"，不报原始群号/QQ 号。
const originKinds = new Map();
for (const x of items) {
  const k = (x.origin && x.origin.kind) || '未标注';
  originKinds.set(k, (originKinds.get(k) || 0) + 1);
}
console.log(`  来源会话（origin）：${[...originKinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
if (!(originKinds.get('group') || 0) && !(originKinds.get('user') || 0)) {
  console.log('  （老条目全未标注属正常；新写入起会带 origin，等下一批复盘再看分布）');
}

console.log('\n=== C. 质量信号 ===');
const noEv = items.filter((x) => !String(x.evidence || '').trim());
const lowConf = items.filter((x) => Number(x.conf ?? 1) < 0.6);
const noWhen = items.filter((x) => !String(x.when || '').trim());
console.log(`  证据为空：${noEv.length}（${pct(noEv.length, items.length)}）`);
console.log(`  置信 <0.6：${lowConf.length}（${pct(lowConf.length, items.length)}）`);
console.log(`  缺触发条件(when 为空)：${noWhen.length}（${pct(noWhen.length, items.length)}）`);
for (const layer of [...byLayer.keys()]) {
  const g = items.filter((x) => (x.layer || 'none') === layer);
  const zero = g.filter((x) => !Number(x.hitCount)).length;
  const hits = g.reduce((s, x) => s + (Number(x.hitCount) || 0), 0);
  const conf = g.reduce((s, x) => s + (Number(x.conf) || 0), 0) / (g.length || 1);
  console.log(`  ${layer}：${g.length} 条 · 未召回 ${zero}（${pct(zero, g.length)}）· 总命中 ${hits} · 均置信 ${conf.toFixed(2)}`);
}

console.log('\n=== D. 出口：observe 能不能升上去 ===');
// 与内核 promoteExperiences 同口径：scene+action 的 bigram 相似度 ≥ familySimilarity(0.35) 视为同族
const bigram = (s) => {
  const S = new Set();
  const z = s.toLowerCase().replace(/\s+/g, '');
  for (let i = 0; i < z.length - 1; i++) S.add(z.slice(i, i + 2));
  return S;
};
const feat = (x) => bigram([x.scene, x.action].filter(Boolean).join(' '));
const obs = items.filter((x) => (x.layer || 'observe') === 'observe');
const G = obs.map((x) => ({ x, g: feat(x) }));
const par = G.map((_, i) => i);
const find = (i) => (par[i] === i ? i : (par[i] = find(par[i])));
const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
for (let i = 0; i < G.length; i++) {
  for (let j = i + 1; j < G.length; j++) {
    const A1 = G[i].g, B1 = G[j].g;
    let inter = 0;
    for (const k of A1) if (B1.has(k)) inter++;
    const jac = inter / (A1.size + B1.size - inter || 1);
    if (jac >= 0.35) uni(i, j);
  }
}
const fam = new Map();
G.forEach((_, i) => { const r = find(i); fam.set(r, (fam.get(r) || 0) + 1); });
const sizes = [...fam.values()].sort((a, b) => b - a);
const ge3 = sizes.filter((n) => n >= 3);
console.log(`  observe ${obs.length} 条 → ${sizes.length} 族（门槛 bigram Jaccard ≥0.35）`);
console.log(`  ≥3 条的族：${ge3.length} 个，覆盖 ${ge3.reduce((a, b) => a + b, 0)} 条；孤条 ${sizes.filter((n) => n === 1).length} 条`);
if (!ge3.length && obs.length) {
  console.log('  ⚠ observe 层没有任何一族够 3 条 —— 按当前配置永远 promote 不了，只能等 14 天 TTL 过期');
}

console.log('\n=== E. 淘汰 ===');
if (fs.existsSync(A)) {
  const arch = fs.readFileSync(A, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const why = new Map();
  for (const x of arch) {
    const k = x.reason || x.why || 'none';
    why.set(k, (why.get(k) || 0) + 1);
  }
  console.log(`  archive.jsonl 已淘汰 ${arch.length} 条：${[...why.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
}

console.log('\n=== F. 抽象度：这条写下来能不能复用 ===');
// 判据只数「一次性信号」：当天指代词、路径/命令、版本号、URL。
// 技术词本身不算噪音（它往往是主题），所以不拿"像不像技术"来判。
const ONESHOT = /今天|昨天|刚才|今晚|这次|上次|这轮|眼下|刚刚|第[一二三四五六七八九十\d]{1,3}[刀轮步次]/;
const TECH = /[A-Za-z0-9_-]+\.(?:js|mjs|cjs|json|md|yml|yaml|html|ts|py)|node\s+scripts|npm\s+run|https?:\/\//;
const VER = /\b\d+\.\d+(?:\.\d+)?\b/g;
const abstractScore = (x) => {
  const s = [x.scene, x.when, x.action].filter(Boolean).join(' ');
  let n = 0;
  if (ONESHOT.test(s)) n += 2;
  n += (s.match(TECH) || []).length;
  n += (s.match(VER) || []).length;
  return n;
};
const buckets = { 通用: [], 半通用: [], 一次性: [] };
for (const x of items) {
  const n = abstractScore(x);
  buckets[n === 0 ? '通用' : n <= 2 ? '半通用' : '一次性'].push(x);
}
for (const [k, g] of Object.entries(buckets)) console.log(`  ${k}：${g.length} 条（${pct(g.length, items.length)}）`);
for (const k of ['半通用', '一次性']) {
  for (const x of buckets[k].slice(-2)) console.log(`    例·${k}：${String(x.scene || x.action || '').slice(0, 44)}`);
}
const oneShot = buckets['一次性'].length;
if (oneShot / (items.length || 1) > 0.4) {
  console.log(`  ⚠ 一次性表述占 ${pct(oneShot, items.length)} —— 写进来就带着当天/路径，天然凑不成族`);
}

console.log('\n=== G. 语义族规模（读已落盘向量，零 token）===');
// 为什么要这一段：D 段用 bigram 看族，结论是"凑不成族"；但语义余弦能看出另一件事——
// 这层里大量条目措辞不同、意思同一件事。两个口径合起来才说得清"该不该 promote"。
// 阈值 0.7 是保守线：0.6 会把 163/177 并成一族，那说明"层内同质"，不是"该合并成一条策略"。
const VP = path.join(ROOT, 'state', 'experience', 'vectors.json');
let semMax06 = 0;
if (fs.existsSync(VP)) {
  const vv = JSON.parse(fs.readFileSync(VP, 'utf8'));
  const vec = new Map(Object.entries(vv.items || {}).map(([id, e]) => [id, e.v]));
  const withVec = obs.filter((x) => vec.has(x.id));
  const cos = (a, b) => {
    let s = 0; let na = 0; let nb = 0;
    for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return s / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  };
  console.log(`  observe 有向量 ${withVec.length} / ${obs.length}（模型 ${vv.model} · ${vv.dim} 维）`);
  for (const TH of [0.6, 0.7, 0.8]) {
    const par = withVec.map((_, i) => i);
    const find = (i) => (par[i] === i ? i : (par[i] = find(par[i])));
    const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
    for (let i = 0; i < withVec.length; i++) {
      for (let j = i + 1; j < withVec.length; j++) {
        if (cos(vec.get(withVec[i].id), vec.get(withVec[j].id)) >= TH) uni(i, j);
      }
    }
    const fam = new Map();
    withVec.forEach((_, i) => { const r = find(i); fam.set(r, (fam.get(r) || 0) + 1); });
    const sizes = [...fam.values()].sort((a, b) => b - a);
    const ge3 = sizes.filter((n) => n >= 3);
    if (TH === 0.6) semMax06 = sizes[0] || 0;
    console.log(`  阈值 ${TH}：${sizes.length} 族 · ≥3 条 ${ge3.length} 个（覆盖 ${ge3.reduce((a, b) => a + b, 0)} 条）· 孤条 ${sizes.filter((n) => n === 1).length} · 最大 ${sizes[0] || 0}`);
  }
} else {
  console.log('  无 vectors.json，跳过（先跑一次 syncItemVectors）');
}

console.log('\n=== 小结 ===');
const weak = [];
if (unknown) weak.push(`${unknown} 条来源不明`);
if (noEv.length) weak.push(`${noEv.length} 条无证据`);
if (noWhen.length / items.length > 0.1) weak.push(`${pct(noWhen.length, items.length)} 缺触发条件`);
if (obs.length && !ge3.length) weak.push(`observe 层 bigram 无族可升级（语义 0.6 下最大族 ${semMax06}/${obs.length} 条：是层内同质，不是该合成一条策略）`);
for (const w of weak.length ? weak : ['四项信号均在可接受范围']) console.log(`  · ${w}`);