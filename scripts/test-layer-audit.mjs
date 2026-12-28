#!/usr/bin/env node
// 分层审计判据单测（2026-12-14 夜）：造临时库，验"能判红"而不是"恒绿"。
// 每条判据都要有一个该红的样本——否则它只是永远打印 ok 的装饰。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { layerAudit } from '../src/experience/experience-layer-audit.js';

let pass = 0; let fail = 0;
function ok(name, fn) { try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { fail += 1; console.log(`  ✗ ${name}：${e.message}`); } }
function assert(c, msg) { if (!c) throw new Error(msg || '断言失败'); }

function makeState(items) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layer-audit-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ items, updatedAt: Date.now() }));
  return dir;
}
const base = { createdAt: Date.now() - 86400000, validAt: Date.now() - 86400000, weight: 0.5, conf: 0.5 };

// ① 层计数与中位：三层的 n/中位数都算对
ok('三层计数与中位正确', () => {
  const dir = makeState([
    { ...base, id: 's1', layer: 'strategy', conf: 0.4, weight: 0.2 },
    { ...base, id: 's2', layer: 'strategy', conf: 0.6, weight: 0.4 },
    { ...base, id: 'c1', layer: 'candidate', conf: 1, weight: 0.3 },
    { ...base, id: 'o1', layer: 'observe', conf: 0.9, weight: 0.7 },
    { ...base, id: 'o2', layer: 'observe', conf: 0.95, weight: 0.7 },
  ]);
  const r = layerAudit(dir);
  assert(r.ok, '应该读到库');
  assert(r.total === 5, `total=${r.total}`);
  assert(r.layers.strategy.n === 2 && r.layers.strategy.confMed === 0.5, `strategy confMed=${r.layers.strategy.confMed}`);
  assert(r.layers.observe.n === 2 && r.layers.observe.weightMed === 0.7, `observe weightMed=${r.layers.observe.weightMed}`);
});

// ② 层序倒挂要判红（strategy 比 candidate 还不自信）
ok('层序倒挂判 bad', () => {
  const dir = makeState([
    ...Array.from({ length: 3 }, (_, i) => ({ ...base, id: `s${i}`, layer: 'strategy', conf: 0.5 })),
    ...Array.from({ length: 3 }, (_, i) => ({ ...base, id: `c${i}`, layer: 'candidate', conf: 0.95 })),
  ]);
  const r = layerAudit(dir);
  assert(r.verdict === 'bad', `verdict=${r.verdict}`);
  assert(r.checks.some((c) => c.id === 'layer-order'), '缺 layer-order');
});

// ③ 正常层序不判红（strategy 更自信）
ok('层序正常不判红', () => {
  const dir = makeState([
    ...Array.from({ length: 3 }, (_, i) => ({ ...base, id: `s${i}`, layer: 'strategy', conf: 0.9 })),
    ...Array.from({ length: 3 }, (_, i) => ({ ...base, id: `c${i}`, layer: 'candidate', conf: 0.6 })),
  ]);
  const r = layerAudit(dir);
  assert(!r.checks.some((c) => c.id === 'layer-order'), '不该判 layer-order');
});

// ④ 样本不足不下结论（2 条 vs 1 条的中位数说明不了"层"的事）
ok('小样本不倒挂判断', () => {
  const dir = makeState([
    { ...base, id: 's1', layer: 'strategy', conf: 0.1 },
    { ...base, id: 'c1', layer: 'candidate', conf: 1 },
    { ...base, id: 'c2', layer: 'candidate', conf: 1 },
  ]);
  const r = layerAudit(dir);
  assert(!r.checks.some((c) => c.id === 'layer-order'), '样本 <3 不该判');
});

// ⑤ 召回-权重脱钩要判红（高频召回 **且被印证过**、权重不涨）
ok('召回-权重脱钩判 bad', () => {
  const dir = makeState(Array.from({ length: 6 }, (_, i) => ({ ...base, id: `h${i}`, layer: 'strategy', hitCount: 120, reinforcedCount: 3, weight: 0.2, conf: 0.5 })));
  const r = layerAudit(dir);
  assert(r.checks.some((c) => c.id === 'hot-weight'), '缺 hot-weight');
  assert(r.verdict === 'bad', `verdict=${r.verdict}`);
});

// ⑤b 只被召回、从没被印证 → 不该判红（"被看见"不等于"被验证"，v2 纠正）
ok('只召回没印证不判红', () => {
  const dir = makeState(Array.from({ length: 6 }, (_, i) => ({ ...base, id: `p${i}`, layer: 'strategy', hitCount: 120, reinforcedCount: 0, weight: 0.15, conf: 0.5 })));
  const r = layerAudit(dir);
  assert(!r.checks.some((c) => c.id === 'hot-weight'), '不该判 hot-weight');
  assert(r.useLoop && r.useLoop.hot === 6 && r.useLoop.reinforced === 0, `useLoop=${JSON.stringify(r.useLoop)}`);
});

// ⑥ 注入面口径：observe / noInject / 墓碑 / 过期 都不算，活着的老条算
ok('注入面只数能真进提示词的', () => {
  const dir = makeState([
    { ...base, id: 'a', layer: 'strategy' },
    { ...base, id: 'b', layer: 'candidate' },
    { ...base, id: 'c', layer: 'observe' },
    { ...base, id: 'd', layer: 'strategy', noInject: true },
    { ...base, id: 'e', layer: 'strategy', invalidAt: Date.now() - 3600000 },
    { ...base, id: 'f', layer: 'strategy', expiredAt: Date.now() - 3600000 },
  ]);
  const r = layerAudit(dir);
  assert(r.injectable === 2, `injectable=${r.injectable}`);
  assert(r.cover === 33, `cover=${r.cover}`);
});

// ⑦ 库读不到（没有 policy.json）不炸，返回 ok:false
ok('库缺失返回 ok:false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layer-audit-miss-'));
  const r = layerAudit(dir);
  assert(r.ok === false, 'ok 应为 false');
  assert(r.verdict === 'unknown', `verdict=${r.verdict}`);
});

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
