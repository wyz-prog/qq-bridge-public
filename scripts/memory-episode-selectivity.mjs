#!/usr/bin/env node
/**
 * episode 检索选择性（AUC 版，2026-12-18）
 *
 * 为什么另做一份：现有影子只看「有没有命中」，而库里 3000 条 / 1.3 万句之后任何短句
 * 都能撞到相近句——命中率 89.7% vs 随机 91.2%，BoR 落在 -0.02，指标已经饱和，测不出
 * 「检索到底有没有在挑对的东西」。信息检索里这时候该换的是排序质量指标，不是命中率。
 *
 * 另一个更隐蔽的偏差：真问题取自经验库的 scene（概括句，偏长偏抽象），随机基线取自库内
 * 原句（口语短句）。两者跟库里原句的天然距离本来就不一样，不控制这个混杂，量出来的差异
 * 说不清是「检索有选择性」还是「句子风格更像」。所以这里把负例按长度分桶匹配正例
 * （长度在 ±30% 内才配对），把长度这个变量按住。
 *
 * 指标：AUC = 正例 top1 分 > 负例 top1 分的概率（平局算 0.5）。
 *   0.50 = 与随机不可区分（库密度红利）
 *   0.65 起才算有选择性
 * 结论（2026-12-18 实测，别重走）：这条路走不通，AUC 量出来 0.114 ~ 0.178，方向还是反的。
 * 两处混杂压不下去——①正例是经验库的概括句、负例是库内原句，跟库里原句的天然距离本就不一样；
 * ②负例出自库里，自命中先占满，剔掉同 episode、剔掉同句（p90 仍是 1.0，同句在多条 episode 里重复）
 * 之后负例分数依然更高。所以「原句检索准不准」在没有相关性标注时离线测不出来。
 * 本脚本只作为那次实验的证据保留；要判「命中是否有用」用 memory-episode-relevance.mjs
 * （拿她的回复当弱标签），那份量出来 BoR 0.96 bit，才有区分度。
 *
 * 用法：node scripts/memory-episode-selectivity.mjs [--seed=20261218] [--top=3] [--json]
 * 只读，不写盘、不注入、不改库。
 */
import path from 'node:path';
import { loadExperiences, liveAt } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { searchEpisodes, episodeStats, loadEpisodes } from './memory-episode-store.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const dir = path.resolve(ROOT, flag('dir', 'state/experience'));
const top = Math.max(1, Number(flag('top', 3)) || 3);
const LEN_TOL = 0.3; // 负例长度容差 ±30%

const ep = episodeStats(dir);
const { items } = loadExperiences(path.join(ROOT, 'state'), EXPERIENCE_DEFAULTS);
const queries = items
  .filter((i) => liveAt(i) && i.noInject !== true && i.layer !== 'observe')
  .map((i) => String(i.scene || '').trim())
  .filter((q) => q.length >= 4);

const allSent = [];
for (const r of loadEpisodes(dir)) {
  for (const s of r.sentences || []) {
    const t = String(s).trim();
    if (t.length >= 4) allSent.push({ s: t, ep: String(r.id) });
  }
}

let lcg = (Number(flag('seed', 20261218)) || 20261218) % 2147483648;
const rand01 = () => { lcg = (lcg * 1103515245 + 12345) % 2147483648; return lcg / 2147483648; };
const realSet = new Set(queries);

/** 按长度分桶：找一个字数在 ±LEN_TOL 内、且不是正例的随机句；找不到就退回同桶最近长度。 */
function pickNeg(qlen) {
  const lo = Math.max(4, Math.floor(qlen * (1 - LEN_TOL)));
  const hi = Math.ceil(qlen * (1 + LEN_TOL));
  for (let i = 0; i < 40; i += 1) {
    const q = allSent[Math.floor(rand01() * allSent.length)];
    if (!q || realSet.has(q.s)) continue;
    if (q.s.length >= lo && q.s.length <= hi) return q;
  }
  return null;
}

const pos = [];
for (const q of queries) {
  const hits = searchEpisodes(dir, q, { top });
  pos.push({ q, qlen: q.length, score: hits.length ? hits[0].score : 0, hit: hits.length > 0 });
}

const neg = [];
for (const p of pos) {
  const picked = pickNeg(p.qlen);
  if (!picked) continue;
  // 关键：负例就取自库里，检索必然先命中它自己（searchEpisodes 对每条 episode 只留最佳句，
  // 自己那条分数几乎恒为 1）。不剔掉自命中，量到的就是「这句话出自库里吗」，而不是
  // 「检索有没有选择性」——第一版就栽在这，AUC 0.178，负例分数反而更高。
  const hits = searchEpisodes(dir, picked.s, { top: top + 10 })
    .filter((h) => String(h.id) !== picked.ep);
  neg.push({ q: picked.s, qlen: picked.s.length, score: hits.length ? hits[0].score : 0, hit: hits.length > 0 });
}

// AUC：逐对比较（量级 68×68，够用）
let win = 0, tie = 0, cmp = 0;
for (const p of pos) {
  for (const nQ of neg) {
    cmp += 1;
    if (p.score > nQ.score) win += 1;
    else if (p.score === nQ.score) tie += 1;
  }
}
const auc = cmp ? (win + tie / 2) / cmp : null;

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(3));
};
const posScores = pos.map((x) => x.score);
const negScores = neg.map((x) => x.score);
const posHit = pos.filter((x) => x.hit).length;
const negHit = neg.filter((x) => x.hit).length;
const pP = pos.length ? posHit / pos.length : 0;
const pN = neg.length ? negHit / neg.length : 0;
const borMatched = pP > 0 && pN > 0 ? Math.log2(pP / pN) : null;

const out = {
  episodes: ep.items,
  sentences: allSent.length,
  posQueries: pos.length,
  negQueries: neg.length,
  posMedianLen: pct(pos.map((x) => x.qlen), 0.5),
  negMedianLen: pct(neg.map((x) => x.qlen), 0.5),
  auc: auc === null ? null : Number(auc.toFixed(3)),
  posTop1: { p50: pct(posScores, 0.5), p90: pct(posScores, 0.9), mean: Number((posScores.reduce((a, b) => a + b, 0) / Math.max(1, pos.length)).toFixed(3)) },
  negTop1: { p50: pct(negScores, 0.5), p90: pct(negScores, 0.9), mean: Number((negScores.reduce((a, b) => a + b, 0) / Math.max(1, neg.length)).toFixed(3)) },
  posHitRate: Number((pP * 100).toFixed(1)),
  negHitRate: Number((pN * 100).toFixed(1)),
  borLenMatched: borMatched === null ? null : Number(borMatched.toFixed(2))
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`episode 选择性（长度匹配负例）：库 ${out.episodes} 条 / ${out.sentences} 句 · 正例 ${out.posQueries} · 负例 ${out.negQueries}（长度中位 ${out.negMedianLen} vs 正例 ${out.posMedianLen}）`);
  console.log(`AUC ${out.auc}（0.50 = 与随机不可区分，≥0.65 才算有选择性）`);
  console.log(`top1：正例 p50 ${out.posTop1.p50} / p90 ${out.posTop1.p90}（均 ${out.posTop1.mean}）· 负例 p50 ${out.negTop1.p50} / p90 ${out.negTop1.p90}（均 ${out.negTop1.mean}）`);
  console.log(`命中率（长度已匹配）：正例 ${out.posHitRate}% · 负例 ${out.negHitRate}% · BoR ${out.borLenMatched === null ? '—' : `${out.borLenMatched} bit`}`);
  console.log(out.auc !== null && out.auc >= 0.65
    ? '结论：检索有选择性，可以按真问题分布去谈开真注入。'
    : `结论：AUC ${out.auc} —— 长度这个混杂按住之后仍分不开，说明当前检索对「真问题 vs 随便一句话」没有区分力，别把命中率当能力。`);
}
