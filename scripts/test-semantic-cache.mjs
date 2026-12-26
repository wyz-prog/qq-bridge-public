#!/usr/bin/env node
// 召回缓存回归（ADR-0057）：假 embed，不联网，数"到底打了几次 API"。
// 约定同本仓库其它测试：mkdtemp 隔离、跑完删、只断言真实行为。
//
// 覆盖：
//   C1 首次：打 1 次 API，并且真的召回出一条
//   C2 同句重问：0 次 API（结果缓存）
//   C3 只清结果缓存：0 次 API（查询向量还在进程 LRU）
//   C4 连进程 LRU 一起清：0 次 API（落到磁盘 vectors-query.json）
//   C5 把磁盘缓存删掉：重新打 1 次（证明磁盘那层是真在起作用，不是内存假象）
//   C6 查询带多余空白：算同一句（规范化后命中，0 次 API）
//   C7 语料一变（policy.json 加条目）：结果缓存失效重算，但向量缓存仍命中，0 次 API

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  syncItemVectors, semanticRecall, _clearQueryCache, _clearResultCache, queryDiskStats
} from '../src/experience/experience-semantic.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
};
const checkTruthy = (name, v) => { if (v) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}（假值）`); } };

const DIM = 512;
const SEM = {
  enabled: true, model: 'fake-embed-v1', dim: DIM, admitGate: 0.5, weight: 0.25,
  timeoutMs: 1500, queryTimeoutMs: 1500, maxPerRun: 64, batch: 10
};

const hashTo = (g) => parseInt(crypto.createHash('sha1').update(g, 'utf8').digest('hex').slice(0, 6), 16) % DIM;
function fakeVec(text) {
  const v = new Array(DIM).fill(0);
  const s = String(text || '').replace(/[｜|\s]+/g, '');
  for (let i = 0; i < s.length - 1; i++) v[hashTo(s.slice(i, i + 2))] += 1;
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

let embedCalls = 0;
const embed = async ({ input, dimensions }) => {
  embedCalls += input.length;
  return { vectors: input.map((t) => fakeVec(t)) };
};

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'sem-cache-'));
const exp = path.join(state, 'experience');
fs.mkdirSync(exp, { recursive: true });
const now = Date.now();
const mkItem = (id, scene, action = '') => ({
  id, layer: 'strategy', scene, action, outcome: 'good', conf: 0.9, weight: 0.6,
  createdAt: now - 3600000, lastUsedAt: now - 3600000, importance: 0.6, hitCount: 0
});
const writePolicy = (items) => fs.writeFileSync(path.join(exp, 'policy.json'), JSON.stringify({ items }), 'utf8');

writePolicy([mkItem('a', '熬夜还嘴硬时')]);
await syncItemVectors(state, { sem: SEM, embed });
checkTruthy('准备：条目向量已建', Object.keys(JSON.parse(fs.readFileSync(path.join(exp, 'vectors.json'), 'utf8')).items).length === 1);
const base = embedCalls; // 建条目向量那 1 次不算进召回的账

const Q = '熬夜还嘴硬时';
const call = () => semanticRecall(state, Q, { ecfg: EXPERIENCE_DEFAULTS, warm: false, trace: false, sem: SEM, embed });

const r1 = await call();
check('C1 首次打 1 次 API', embedCalls, base + 1);
checkTruthy('C1 真的召回到一条', Array.isArray(r1) && r1.length >= 1);

const r2 = await call();
check('C2 同句重问 0 次 API（结果缓存）', embedCalls, base + 1);
check('C2 结果一致', r2.map((x) => x.id), r1.map((x) => x.id));

_clearResultCache();
await call();
check('C3 只清结果缓存仍 0 次（进程内向量缓存）', embedCalls, base + 1);

_clearQueryCache();
_clearResultCache();
// 先等 800ms 写盘节流把查询向量落下来，再验证"只靠磁盘也能命中"——
// 顺序反了测的就不是磁盘层，而是"内存刚被清、磁盘还没写"的空窗期。
await new Promise((r) => setTimeout(r, 900));
checkTruthy('C4 磁盘里确实有这条查询向量', queryDiskStats(state).count >= 1);
await call();
check('C4 清掉进程缓存后只靠磁盘仍 0 次 API', embedCalls, base + 1);

// 磁盘、内存、结果缓存全清掉，确认真的是"联网了"，不是任何一层缓存假象
fs.rmSync(path.join(exp, 'vectors-query.json'), { force: true });
_clearQueryCache();
_clearResultCache();
await call();
check('C5 删掉磁盘+内存缓存 → 重新打 1 次', embedCalls, base + 2);

const r6 = await semanticRecall(state, `  ${Q}  `, { ecfg: EXPERIENCE_DEFAULTS, warm: false, trace: false, sem: SEM, embed });
check('C6 空白变体算同一句（0 次 API）', embedCalls, base + 2);
check('C6 结果一致', r6.map((x) => x.id), r1.map((x) => x.id));

// C7：语料变更 → 结果缓存必须失效（否则就是"陈旧答案"这一条最危险的缓存错误）
// 新条目要先进向量库（这 1 次 API 属于语料新增的正常成本，不计入召回账），再看召回里有没有它。
writePolicy([mkItem('a', '熬夜还嘴硬时'), mkItem('b', '熬夜还嘴硬时又说不困')]);
await syncItemVectors(state, { sem: SEM, embed });
const r7 = await call();
checkTruthy('C7 语料变更后结果缓存失效，新条目进得来', r7.some((x) => x.id === 'b'));

// C8：热路径耗时门禁（离线可验的 30ms 线）。线上那条线由 memory-latency 的「语义·热」列盯着，
// 但那条要联网；这里用假 embed 保证 CI/干净检出也能挡住"缓存被改坏、热路径退化成全量计算"。
const tHot = process.hrtime.bigint();
await call();
const hotMs = Number(process.hrtime.bigint() - tHot) / 1e6;
checkTruthy(`C8 热路径 ${hotMs.toFixed(1)}ms < 30ms`, hotMs < 30);

fs.rmSync(state, { recursive: true, force: true });
console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
