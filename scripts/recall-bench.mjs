#!/usr/bin/env node
/**
 * 召回延迟实测（2026-12-14 深夜）
 *
 * 为什么做：记忆九维里「召回 4.6」一直缺一项硬数据——注入到提示词前，
 * 检索到底花多少毫秒。没有这个数，谈"延迟可接受"就是拍脑袋，也没法判断
 * 以后加向量通道/扩库会不会把响应拖慢。
 *
 * 量的是生产真用的那条路：`recallExperiences`（同步、零网络、读 policy.json
 * + bigram/BM25 打分）。语义通道 semanticRecall 要调远端 embed 接口，属另一套账，
 * 默认不测（--with-semantic 才能测，需要网络凭证，不放进定时任务）。
 *
 * 用法：node scripts/recall-bench.mjs [--n=100] [--rounds=3] [--json] [--state=state]
 * 判据（写进文档的口径）：p95 ≤ 30ms 视为"注入侧无感"；> 30ms 就要查是哪一步慢。
 */
import path from 'node:path';
import fs from 'node:fs';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { loadExperiences } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const stateDir = path.resolve(ROOT, flag('state', 'state'));
const N = Math.max(10, Number(flag('n', 100)) || 100);
const ROUNDS = Math.max(1, Number(flag('rounds', 3)) || 3);
const asJson = argv.includes('--json');

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const pool = items
  .filter((i) => i && i.layer !== 'observe' && i.noInject !== true)
  .map((i) => String(i.scene || '').trim())
  .filter((q) => q.length >= 4);
if (!pool.length) {
  console.log('库里没有可用的查询样本（都是 observe / 空 scene），不测。');
  process.exit(1);
}
// 样本不够 N 条就循环取，保证每次跑到同样量
const queries = Array.from({ length: N }, (_, i) => pool[i % pool.length]);

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];

const loadMs = [];
const recallMs = [];
for (let r = 0; r < ROUNDS; r += 1) {
  const t0 = performance.now();
  loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
  loadMs.push(performance.now() - t0);
  for (const q of queries) {
    const t1 = performance.now();
    recallExperiences(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS, limit: 3 });
    recallMs.push(performance.now() - t1);
  }
}
const sorted = recallMs.slice().sort((a, b) => a - b);
const sortedLoad = loadMs.slice().sort((a, b) => a - b);
const round1 = (x) => Math.round(x * 10) / 10;
const out = {
  items: items.length,
  queries: N,
  rounds: ROUNDS,
  calls: recallMs.length,
  p50: round1(pct(sorted, 50)),
  p95: round1(pct(sorted, 95)),
  p99: round1(pct(sorted, 99)),
  max: round1(sorted[sorted.length - 1]),
  avg: round1(recallMs.reduce((a, b) => a + b, 0) / recallMs.length),
  loadP50: round1(pct(sortedLoad, 50)),
  loadMax: round1(sortedLoad[sortedLoad.length - 1])
};

if (asJson) console.log(JSON.stringify(out));
else {
  console.log(`召回延迟：库 ${out.items} 条 · ${out.calls} 次调用（${out.queries} 问 × ${out.rounds} 轮）`);
  console.log(`  p50 ${out.p50}ms · p95 ${out.p95}ms · p99 ${out.p99}ms · max ${out.max}ms · 均值 ${out.avg}ms`);
  console.log(`  其中读库（policy.json）p50 ${out.loadP50}ms / max ${out.loadMax}ms`);
  console.log(`  判据：p95 ${out.p95 <= 30 ? '≤' : '>'} 30ms —— ${out.p95 <= 30 ? '注入侧无感' : '要查哪一步慢了'}`);
}
// 把结果落一份到 work 目录，方便文档引用（不进 git 的临时产物）
try {
  fs.mkdirSync(path.join(ROOT, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'tmp', 'recall-bench.last.json'), JSON.stringify({ ...out, at: Date.now() }), 'utf8');
} catch { /* 落盘失败不影响读数 */ }
