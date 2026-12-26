#!/usr/bin/env node
// 零命中兜底（2026-12-12，ADR-0023）：离线验证，不打网络。
//
// 判的是四件事：
//   ① 字面/语义都没命中，但库里有"向量上最接近"的一条 → 垫 1 条；
//   ② 最接近的那条也不够近（余弦 < fallbackGate）→ 一条都不垫（宁可空着）；
//   ③ 正常通道已经命中 → 兜底不许插手（不能把覆盖率刷成假的）；
//   ④ 关闭开关（fallbackEnabled=false）→ 退回旧行为。
//
// 造样本的办法：用假 embedder 落一次向量，再手改缓存里的向量，让余弦精确可控。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { semanticRecall, syncItemVectors, readVectorCache, _clearQueryCache } from '../src/experience/experience-semantic.js';
import { recordRecall, memoryMetrics, healthOf } from '../src/experience/experience-metrics.js';

const DIM = 2;
const SEM = { enabled: true, model: 'fake-embed', dim: DIM, admitGate: 0.55, weight: 0.25, timeoutMs: 500, maxPerRun: 100, batch: 10 };
const QV = [1, 0];

// 让"余弦 = k"的条目向量：cos = 0.5 → [0.5, √0.75]
function vecAt(cos) {
  const c = Math.max(-1, Math.min(1, cos));
  return [c, Math.sqrt(Math.max(0, 1 - c * c))];
}

function makeDir(cosValue) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-fb-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const now = Date.now();
  const items = [
    { id: 's1', scene: '别人打听我的住址', action: '只说在哪，不说具体门牌', layer: 'strategy', weight: 0.65, conf: 0.6, hitCount: 0, createdAt: now, lastUsedAt: now }
  ];
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: now, items }, null, 2));
  return { dir, items };
}

const fakeEmbed = async ({ input }) => ({ vectors: input.map(() => QV.slice()), model: SEM.model, usage: {} });

async function seed(dir, items, cosValue) {
  // 先落一次向量（让 h 与语义层算出来的完全一致），再把值改到目标余弦。
  await syncItemVectors(dir, { items, sem: SEM, embed: fakeEmbed });
  const cache = readVectorCache(dir);
  cache.items.s1.v = vecAt(cosValue);
  fs.writeFileSync(path.join(dir, 'experience', 'vectors.json'), JSON.stringify(cache, null, 2));
  _clearQueryCache();
}

let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${extra ? ' —— ' + extra : ''}`); }
};

console.log('\n【零命中兜底】');

// ① 余弦 0.50（低于 admitGate 0.55，高于 fallbackGate 0.45）→ 垫 1 条
{
  const { dir, items } = makeDir(0.5);
  await seed(dir, items, 0.5);
  const got = await semanticRecall(dir, '今天中午吃什么', { limit: 5, sem: SEM, ecfg: {}, embed: fakeEmbed });
  ok('字面 0 命中时兜底垫 1 条', got.length === 1 && got[0].id === 's1', `实际 ${got.map((i) => i.id).join(',') || '空'}`);
}

// ② 余弦 0.30（低于 fallbackGate）→ 一条都不垫
{
  const { dir, items } = makeDir(0.3);
  await seed(dir, items, 0.3);
  const got = await semanticRecall(dir, '今天中午吃什么', { limit: 5, sem: SEM, ecfg: {}, embed: fakeEmbed });
  ok('不够近就不垫（宁可空着，也不硬塞）', got.length === 0, `实际 ${got.map((i) => i.id).join(',') || '空'}`);
}

// ③ 正常通道已命中 → 兜底不插手
{
  const { dir, items } = makeDir(0.5);
  await seed(dir, items, 0.5);
  const got = await semanticRecall(dir, '别人打听我的住址该怎么办', { limit: 5, sem: SEM, ecfg: {}, embed: fakeEmbed });
  ok('正常命中时不走兜底（结果仍是被命中的那条）', got.length >= 1 && got[0].id === 's1');
}

// ④ 开关关掉 → 退回旧行为（0 条）
{
  const { dir, items } = makeDir(0.5);
  await seed(dir, items, 0.5);
  const got = await semanticRecall(dir, '今天中午吃什么', { limit: 5, sem: SEM, ecfg: { fallbackEnabled: false }, embed: fakeEmbed });
  ok('fallbackEnabled=false → 一条都不垫', got.length === 0);
}

// ⑤ 门槛可调：把 fallbackGate 抬到 0.6 → 0.5 的也不垫
{
  const { dir, items } = makeDir(0.5);
  await seed(dir, items, 0.5);
  const got = await semanticRecall(dir, '今天中午吃什么', { limit: 5, sem: SEM, ecfg: { fallbackGate: 0.6 }, embed: fakeEmbed });
  ok('fallbackGate 抬到 0.6 → 0.5 不再垫', got.length === 0);
}

// ⑥ 账本与面板：兜底要单记，不许混进"正常命中"
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-fb-m-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const p = path.join(dir, 'experience', 'inject-stats.jsonl');
  const rows = [];
  // 40 轮命中（样本够 20 才判"兜底占多数"），其中 25 轮是垫的 → 62.5%
  for (let i = 0; i < 60; i++) rows.push(JSON.stringify({ at: 1_700_000_000_000 + i, expHits: i < 40 ? 1 : 0 }));
  fs.writeFileSync(p, rows.join('\n') + '\n', 'utf8');
  for (let i = 0; i < 25; i++) recordRecall(dir, { via: 'inject', n: 1, at: 1_700_000_000_100 + i, fallback: true });
  for (let i = 0; i < 15; i++) recordRecall(dir, { via: 'inject', n: 1, at: 1_700_000_000_200 + i });
  const m = memoryMetrics(dir);
  ok('面板单列兜底轮次', m.inject.fallback === 25, String(m.inject.fallback));
  const h = healthOf(m);
  ok('兜底占多数 → 报 fallback-heavy', h.alerts.some((a) => a.code === 'fallback-heavy'), JSON.stringify(h.alerts.map((a) => a.code)));
  ok('兜底多时不再说"正常门槛是主力"', !h.alerts.some((a) => a.code === 'fallback-used'));
}

console.log(`\n零命中兜底：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);