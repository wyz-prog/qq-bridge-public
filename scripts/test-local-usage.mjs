#!/usr/bin/env node
/** local-usage.mjs 单测：零探针本地账本昨日用量聚合。TDD 判据先行。 */
import assert from 'node:assert/strict';
import { aggregateDay, providerToPlatform, mergeLocalUsage } from '../src/local-usage.mjs';

let pass = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

// 造一份带时区的账本样本：昨日两条 raccoon、一条 qoder，今日一条，一条坏行。
const SAMPLES = [
  { k: 'base', t: Date.parse('2026-12-04T10:00:00+08:00'), provider: 'raccoon', b: { cacheMiss: 100, output: 50 } },
  { k: 'turn', t: Date.parse('2026-12-04T11:00:00+08:00'), provider: 'raccoon', b: { cacheHit: 200, output: 30 } },
  { k: 'base', t: Date.parse('2026-12-04T12:00:00+08:00'), provider: 'qoder', b: { cacheMiss: 10, output: 5 } },
  { k: 'evict', t: Date.parse('2026-12-04T13:00:00+08:00'), provider: 'raccoon', b: { cacheMiss: 999 } }, // 缓存淘汰不算
  { k: 'base', t: Date.parse('2026-12-05T01:00:00+08:00'), provider: 'raccoon', b: { cacheMiss: 7 } },   // 今日不算
  null, // 坏行
];

test('按北京时间聚合昨日真实调用，evict/今日/坏行不计', () => {
  const r = aggregateDay(SAMPLES, '2026-12-04');
  assert.equal(r.raccoon.calls, 2, 'raccoon 昨日 2 次真实调用');
  assert.equal(r.raccoon.tokens, 380, '100+50+200+30');
  assert.equal(r.qoder.calls, 1);
  assert.equal(r.qoder.tokens, 15);
  assert.equal(r.qoder['-vision'] === undefined, true, 'vision 变体独立');
  assert.equal(r.scanned, 5, '两条 base/turn raccoon + qoder + evict + 今日 = 5 条有效解析');
});

test('provider→平台映射：多 provider 归并到同一平台', () => {
  assert.equal(providerToPlatform('raccoon'), '浣熊');
  assert.equal(providerToPlatform('qoder'), 'Qoder');
  assert.equal(providerToPlatform('qoder-vision'), 'Qoder');
  assert.equal(providerToPlatform('wps-lingxi'), '灵犀');
  assert.equal(providerToPlatform('teleagent'), '天翼');
  assert.equal(providerToPlatform('officeace'), '果办');
  assert.equal(providerToPlatform('router'), 'loomy');
  assert.equal(providerToPlatform('modelscope'), '魔塔');
  assert.equal(providerToPlatform('zhipu'), null, '无对应余额表的厂家返回 null');
});

test('mergeLocalUsage：把昨日调用合并进表格行，标注来源', () => {
  const rows = [
    { platform: '浣熊', account: '6281', balance: 100 },
    { platform: 'Qoder', account: '合计', balance: 598 },
    { platform: '天翼', account: 'user_3', balance: 400 },
    { platform: 'MiniMax', account: 'new', balance: 400 },
  ];
  const agg = {
    raccoon: { calls: 66, tokens: 5826897 },
    qoder: { calls: 10, tokens: 1000 },
    'qoder-vision': { calls: 186, tokens: 18898246 },
    teleagent: { calls: 7, tokens: 478330 },
  };
  mergeLocalUsage(rows, agg);
  assert.equal(rows[0].localCalls, undefined, '浣熊有官方账单，不被本地账本覆盖');
  assert.equal(rows[1].localCalls, 196, 'Qoder 合并 qoder + qoder-vision');
  assert.equal(rows[1].localSource, '本地记账');
  assert.equal(rows[3].localCalls, undefined, 'MiniMax 无本厂家 provider，不伪造');
});

test('同一平台多行账号时本地用量只落合计行，不重复计数', () => {
  const rows = [
    { platform: '天翼', account: '152', balance: 1500 },
    { platform: '天翼', account: 'user_3', balance: 400 },
    { platform: '天翼', account: '合计', balance: 0 },
  ];
  mergeLocalUsage(rows, { teleagent: { calls: 7, tokens: 478330 } });
  assert.equal(rows[2].localCalls, 7, '合计行拿到平台合计');
  assert.equal(rows[0].localCalls, undefined, '非合计行不重复标注');
  assert.equal(rows[1].localCalls, undefined, '非合计行不重复标注');
});

if (!process.exitCode) console.log(`\n${pass}/${pass} PASS`);
