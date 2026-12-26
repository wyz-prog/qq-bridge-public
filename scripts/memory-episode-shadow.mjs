#!/usr/bin/env node
/**
 * episode 影子对照（只读，2026-12-14 夜，ADR-0073 的 shadow 前置）
 *
 * 为什么做：episode 库已经有真数据（qq-history / qq-live 两个来源），但"够不够用"
 * 不能凭感觉。这里不注入、不改行为，只拿经验库里可注入的 scene 当问题，去 episode
 * 库里做零模型句检索，量三件事：命中率、top1 分数分布、命中句平均长度。
 * 等条数上量（≥200 条且来源≥2 类）再拿同一份脚本做前后对照。
 *
 * 用法：node scripts/memory-episode-shadow.mjs [--dir=state/experience] [--top=3] [--json]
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

const ep = episodeStats(dir);
const { items } = loadExperiences(path.join(ROOT, 'state'), EXPERIENCE_DEFAULTS);
const queries = items
  .filter((i) => liveAt(i) && i.noInject !== true && i.layer !== 'observe')
  .map((i) => String(i.scene || '').trim())
  .filter((q) => q.length >= 4);

const rows = [];
for (const q of queries) {
  const hits = searchEpisodes(dir, q, { top });
  rows.push({
    qlen: q.length,
    n: hits.length,
    top: hits.length ? hits[0].score : 0,
    sentLen: hits.length ? hits[0].sentence.length : 0
  });
}

const n = rows.length;
const hitN = rows.filter((r) => r.n > 0).length;
const avgTop = n ? rows.reduce((a, r) => a + r.top, 0) / n : 0;
const strong = rows.filter((r) => r.top >= 0.15).length;
const mid = rows.filter((r) => r.top >= 0.08 && r.top < 0.15).length;
const avgSent = rows.filter((r) => r.n > 0).reduce((a, r) => a + r.sentLen, 0) / Math.max(1, hitN);

// 随机基线（2026-12-15 新增）：光看命中率会被"库太密"骗到——真流量影子 100% 命中，
// 可能只说明任何句子都能撞到相近句。社区口径（arXiv 2605.18857「The 99% Success Paradox」）：
// 命中率必须相对随机基线（BoR = log2(Pobs / Prand)），≥0 才算"比随机更有选择性"。
// 这里拿库内随机句当查询，剔除"自己命中自己"（sentence 完全相同）后再看还剩多少命中。
const allSent = [];
for (const r of loadEpisodes(dir)) {
  for (const s of r.sentences || []) if (String(s).length >= 4) allSent.push(String(s));
}
let lcg = (Number(flag('seed', 20261215)) || 20261215) % 2147483648;
const rand01 = () => { lcg = (lcg * 1103515245 + 12345) % 2147483648; return lcg / 2147483648; };
const realSet = new Set(queries);
const randQ = [];
for (let i = 0; i < Math.max(5, n) && allSent.length; i += 1) {
  const q = allSent[Math.floor(rand01() * allSent.length)];
  if (!q || realSet.has(q)) continue;
  randQ.push(q);
}
let randHit = 0;
for (const q of randQ) {
  const hits = searchEpisodes(dir, q, { top: top + 2 }).filter((h) => h.sentence !== q);
  if (hits.length) randHit += 1;
}
const pHit = n ? hitN / n : 0;
const pRand = randQ.length ? randHit / randQ.length : 0;
const bor = pHit > 0 && pRand > 0 ? Math.log2(pHit / pRand) : null;

const out = {
  episodes: ep.items,
  sources: ep.bySource,
  queries: n,
  hit: hitN,
  hitRate: n ? Number((hitN / n).toFixed(3)) : 0,
  avgTop: Number(avgTop.toFixed(3)),
  strong,
  mid,
  avgSentenceLen: Math.round(avgSent),
  randQueries: randQ.length,
  randHit,
  randHitRate: randQ.length ? Number((randHit / randQ.length).toFixed(3)) : 0,
  bor: bor === null ? null : Number(bor.toFixed(2))
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`episode 影子：库 ${out.episodes} 条（${Object.keys(out.sources).join('/') || '空'}）· 问题 ${n} 条 · 有命中 ${hitN}（${(out.hitRate * 100).toFixed(1)}%）· top1 均分 ${out.avgTop} · 强命中 ${strong} / 弱命中 ${mid} · 命中句均长 ${out.avgSentenceLen} 字`);
  console.log(`随机基线：问题 ${out.randQueries} 条 · 命中 ${out.randHit}（${(out.randHitRate * 100).toFixed(1)}%）· 选择性 BoR ${out.bor === null ? '—（随机基线 0，无法算）' : `${out.bor} bit`}${out.bor !== null && out.bor <= 0.5 ? ' ← 命中主要是库密度红利，不代表语义相关' : ''}`);
  if (out.episodes < 200) {
    console.log(`判据未达：库 ${out.episodes} < 200 条，本轮只记基线，不开 shadow 注入`);
  }
}
