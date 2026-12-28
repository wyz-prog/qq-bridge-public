#!/usr/bin/env node
/**
 * 改写正例基准（只读，2026-12-14）
 *
 * 为什么做：ab-bench 的正例是"拿库里 scene 原文当查询"，天然满分（26/26）。
 * 这说明它测的是"库里有就能找回来"，不是"用户换个说法还能找回来"。
 * 社区口径（LongMemEval / LoCoMo）的正例都是**改写过的自然问法**，不是原文。
 * 这里给正例加两档难度：去专名（删引号词与英文/数字 token）、口语化（加"我这边/前两天"前缀 + 去专名），
 * 看命中率掉多少——它决定"召回 4.6"这个分数是不是靠原文基准撑出来的。
 *
 * 用法：node scripts/memory-rewrite-bench.mjs [--sample=30] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadExperiences, liveAt } from '../src/experience/experience-store.js';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const asJson = argv.includes('--json');
const sample = Math.max(5, Number(flag('sample', 30)) || 30);
const stateDir = path.join(ROOT, 'state');

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const live = items.filter((i) => liveAt(i) && i.noInject !== true && i.layer !== 'observe');
const picked = [];
const step = Math.max(1, Math.floor(live.length / sample));
for (let i = 0; i < live.length && picked.length < sample; i += step) picked.push(live[i]);

const stripNames = (s) => String(s)
  .replace(/[「」『』"'“”‘’]/g, '')
  .replace(/[A-Za-z0-9_./:-]{2,}/g, '')
  .replace(/\s+/g, ' ')
  .trim();
const casual = (s) => `我这边前两天遇到${stripNames(s)}，怎么弄`;

const forms = [
  { name: '原文（基线）', q: (x) => String(x.scene || '') },
  { name: '去专名', q: (x) => stripNames(x.scene) },
  { name: '口语化', q: (x) => casual(x.scene) }
];

const rows = [];
for (const f of forms) {
  let hit = 0;
  const miss = [];
  for (const it of picked) {
    const q = f.q(it);
    const hits = await recallExperiences(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS });
    if (hits.length) hit += 1; else miss.push(q.slice(0, 36));
  }
  rows.push({ form: f.name, n: picked.length, hit, rate: Number((hit / picked.length).toFixed(3)), miss: miss.slice(0, 4) });
}

if (asJson) {
  console.log(JSON.stringify({ at: new Date().toISOString(), sample: picked.length, rows }));
} else {
  console.log(`改写正例基准（纯字面）· 库 ${live.length} 条可用 · 取样 ${picked.length}`);
  for (const r of rows) {
    console.log(`  ${r.form} · 命中 ${r.hit}/${r.n}（${(r.rate * 100).toFixed(1)}%）${r.miss.length ? ' · 漏：' + r.miss[0] : ''}`);
  }
  const base = rows[0].rate;
  for (const r of rows.slice(1)) {
    const d = (base - r.rate) * 100;
    console.log(`  ${r.form} 比原文掉 ${d.toFixed(1)}pp${d > 20 ? ' —— 原文基准撑起的分不实，召回分应按此修正' : d > 5 ? ' —— 改写后有明显折损，需在文档里注明' : ' —— 改写几乎不掉，原文基准可用'}`);
  }
}
void fs;
