#!/usr/bin/env node
// 检索延迟实测（2026-12-12）：面板里的「成本」行读的是运行账本，这个脚本负责**现在就能量一次**。
//
// 为什么不直接把数字写进账本：账本记的是真实运行（注入/主动查），拿基准去灌会把
// 「主动查询次数」「召回覆盖率」这些主指标搅浑。所以这里只量、只打印，不落盘。
//
// 判据（宁严勿宽，因为我们真正要防的是"唤醒被拖慢"）：
//   · 字面链路 p95 > 100ms  → 该看是不是库太大 / 打分逻辑变慢
//   · 语义链路 p95 > 1500ms → 该看 embed 服务与网络（这段是唤醒首字的真实成本）
//
// 用法：
//   node scripts/memory-latency.mjs                 # 真库抽样 20 条场景当查询
//   node scripts/memory-latency.mjs --sample=50 --json
//   node scripts/memory-latency.mjs --no-sem        # 只量字面（不联网）
//   node scripts/memory-latency.mjs --fail-on-slow  # 超阈值 exit 1（给 CI/定时体检用）

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences } from '../src/experience/experience-store.js';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { semanticRecall } from '../src/experience/experience-semantic.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const hit = argv.find((a) => a.startsWith(`${f}=`));
  return hit ? hit.slice(f.length + 1) : d;
};

const stateDir = path.resolve(val('--state', path.join(HERE, '..', 'state')));
const sample = Math.max(1, Number(val('--sample', 20)) || 20);
const withSem = !has('--no-sem');
const asJson = has('--json');
const failOnSlow = has('--fail-on-slow');

const LITERAL_P95_LIMIT = 100;
const SEM_P95_LIMIT = 1500;
// 热链路阈值（ADR-0057）：同句重问应当基本不花时间——超了说明缓存在漏（key 没规范化、
// 语料版本没钉住、或者缓存对象被写坏了）。30ms 是留给人肉抖动余量的线，不是"优化目标"。
const SEM_WARM_P95_LIMIT = 30;

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[idx];
}

function stat(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  return {
    n: s.length,
    p50: quantile(s, 0.5),
    p95: quantile(s, 0.95),
    max: s.length ? s[s.length - 1] : null
  };
}

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const usable = (Array.isArray(items) ? items : []).filter((it) => it && !it.invalidAt && it.scene);
if (!usable.length) {
  console.log('库里没有可用条目，量不了延迟。');
  process.exit(0);
}
// 用真实场景当查询：顺序抽样，避免只测到某一段相似的条目。
const step = Math.max(1, Math.floor(usable.length / sample));
const queries = [];
for (let i = 0; i < usable.length && queries.length < sample; i += step) queries.push(String(usable[i].scene));

const literal = [];
const semCold = [];
const semWarm = [];
for (const q of queries) {
  const t0 = process.hrtime.bigint();
  recallExperiences(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS });
  literal.push(Number(process.hrtime.bigint() - t0) / 1e6);
  if (!withSem) continue;
  const t1 = process.hrtime.bigint();
  try {
    await semanticRecall(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS, warm: false });
  } catch { /* 量不到就跳过，不让基准崩 */ }
  semCold.push(Number(process.hrtime.bigint() - t1) / 1e6);
}
// 第二轮：同一批 query 再跑一次。第一轮已经填了内存/磁盘查询向量缓存与结果缓存，
// 这一轮量的是"重复问句"的真实成本（ADR-0057）。两列分开报，别拿热的那列冒充线上。
if (withSem) {
  for (const q of queries) {
    const t1 = process.hrtime.bigint();
    try {
      await semanticRecall(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS, warm: false });
    } catch { /* 同上 */ }
    semWarm.push(Number(process.hrtime.bigint() - t1) / 1e6);
  }
}

const lit = stat(literal.map((v) => Math.round(v)));
const semColdStat = stat(semCold.map((v) => Math.round(v * 10) / 10));
const semWarmStat = stat(semWarm.map((v) => Math.round(v * 10) / 10));
const out = {
  at: Date.now(),
  state: stateDir,
  items: usable.length,
  sample: queries.length,
  literal: lit,
  semanticCold: withSem ? semColdStat : null,
  semanticWarm: withSem ? semWarmStat : null,
  limits: { literalP95: LITERAL_P95_LIMIT, semanticP95: SEM_P95_LIMIT, semanticWarmP95: SEM_WARM_P95_LIMIT }
};

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const f = (s) => (s.n ? `p50 ${s.p50}ms · p95 ${s.p95}ms · max ${s.max}ms（n ${s.n}）` : '没量到（n=0）');
  console.log(`检索延迟实测 · ${stateDir}`);
  console.log(`  库 ${usable.length} 条 · 抽样 ${queries.length} 条真实场景当查询`);
  console.log(`  字面链路　${f(lit)}　阈值 p95 ≤ ${LITERAL_P95_LIMIT}ms`);
  if (withSem) {
    console.log(`  语义·冷　 ${f(semColdStat)}　阈值 p95 ≤ ${SEM_P95_LIMIT}ms（新问句，含 embed 网络往返）`);
    console.log(`  语义·热　 ${f(semWarmStat)}　阈值 p95 ≤ ${SEM_WARM_P95_LIMIT}ms（同句重问，命中向量/结果缓存）`);
  }
}

const bad = [];
if (lit.n && lit.p95 > LITERAL_P95_LIMIT) bad.push(`字面 p95 ${lit.p95}ms > ${LITERAL_P95_LIMIT}`);
if (semColdStat.n && semColdStat.p95 > SEM_P95_LIMIT) bad.push(`语义·冷 p95 ${semColdStat.p95}ms > ${SEM_P95_LIMIT}`);
if (semWarmStat.n && semWarmStat.p95 > SEM_WARM_P95_LIMIT) bad.push(`语义·热 p95 ${semWarmStat.p95}ms > ${SEM_WARM_P95_LIMIT}`);
if (bad.length) {
  if (failOnSlow) {
    console.error(`✗ 超阈值：${bad.join('；')}`);
    process.exit(1);
  }
  console.log(`⚠ 超阈值：${bad.join('；')}`);
}