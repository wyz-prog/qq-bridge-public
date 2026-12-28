#!/usr/bin/env node
// 时间旅行查询（2026-12-12，对标 Zep 的双时态）：
// 「那一刻的库」到底算数哪些条目——只靠墓碑（invalidAt）回答不了，
// 还得知道每条什么时候开始算数（validAt）、什么时候过期（expiredAt）。
//
// 用法：
//   node scripts/experience-asof.mjs                          # 现在（= 面板口径），顺手给状态分布
//   node scripts/experience-asof.mjs --at 2026-12-01          # 那天 00:00 的库
//   node scripts/experience-asof.mjs --at "2026-12-01 18:30"
//   node scripts/experience-asof.mjs --at 2026-12-01 --json
//   node scripts/experience-asof.mjs --at 2026-12-01 --scene 重启   # 只看含这个词的
//
// 为什么不复用 listExperiences：那个按权重排序、只管"现在"，而且不带时间轴；
// 这里要的是"给定时刻 → 有效集合"，判据只能有一个来源（store 的 liveAt）。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences, liveAt, normalizeLayer } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const val = (f, d) => {
  // 两种写法都认：--at=2026-12-01 和 --at 2026-12-01（第一版只认等号，手敲时空格写法会静默变成"现在"）。
  const eq = argv.find((a) => a.startsWith(`${f}=`));
  if (eq) return eq.slice(f.length + 1);
  const i = argv.indexOf(f);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return d;
};

function parseAt(s) {
  if (!s) return Date.now();
  const raw = String(s).trim();
  // 「2026-12-01」按本地时间当天的 00:00；带时间的按原样交给 Date。
  const t = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
  const ms = t.getTime();
  if (!Number.isFinite(ms)) {
    console.error(`认不出这个时间：${raw}（例：2026-12-01 或 "2026-12-01 18:30"）`);
    process.exit(2);
  }
  return ms;
}

const stateDir = path.resolve(val('--state', path.join(HERE, '..', 'state')));
const at = parseAt(val('--at', ''));
const keyword = val('--scene', '');
const asJson = argv.includes('--json');

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const all = Array.isArray(items) ? items : [];

const fmt = (ms) => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—');
const live = [];
const stats = { live: 0, invalidated: 0, expired: 0, notYet: 0, observe: 0, total: all.length };
const now = Date.now();

for (const it of all) {
  const isLiveHere = liveAt(it, at);
  const isLiveNow = liveAt(it, now);
  if (isLiveHere) { live.push(it); stats.live++; }
  else if (!isLiveNow) {
    if (Number(it.invalidAt)) stats.invalidated++;
    else if (Number(it.expiredAt)) stats.expired++;
    else stats.observe++;
  } else stats.notYet++; // 现在算数、那一刻还没生效
}
stats.observeLayer = all.filter((it) => normalizeLayer(it) === 'observe').length;

const picked = keyword
  ? live.filter((it) => `${it.scene || ''} ${it.action || ''}`.includes(keyword))
  : live;

if (asJson) {
  console.log(JSON.stringify({
    at, atText: fmt(at), stateDir, total: all.length, stats,
    items: picked.map((it) => ({
      id: it.id, scene: it.scene, action: it.action, layer: normalizeLayer(it),
      validAt: it.validAt || it.createdAt || null,
      invalidAt: it.invalidAt || null,
      expiredAt: it.expiredAt || null
    }))
  }, null, 2));
  process.exit(0);
}

console.log(`\n【${fmt(at)} 那一刻，库里算数的条目】 ${picked.length} / ${all.length} 条`);
console.log(`状态分布（按现在）：有效 ${stats.live} · 已失效 ${stats.invalidated} · 已过期 ${stats.expired} · 当时未生效 ${stats.notYet} · 观察层 ${stats.observeLayer}（不注入）`);
for (const it of picked.slice(0, 20)) {
  const start = it.validAt || it.createdAt || 0;
  const end = Number(it.invalidAt) || Number(it.expiredAt) || 0;
  console.log(`  · [${normalizeLayer(it)}] ${String(it.scene || '').slice(0, 28)} → ${String(it.action || '').slice(0, 20)}`);
  console.log(`      有效 ${fmt(start)} ~ ${end ? fmt(end) : '现在'}`);
}
if (picked.length > 20) console.log(`  …还有 ${picked.length - 20} 条（用 --json 看全量）`);
console.log('');