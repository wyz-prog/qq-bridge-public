#!/usr/bin/env node
// test-relationship-dynamics.mjs — 关系动态注入 + 跳级验证链（2026-11-26）
//
// 覆盖三件新东西：
//   ① Mio「2 天不聊自然淡」：多轴账本的空闲衰减（含「结算时钟 vs 互动时钟」的坑）
//   ② 关系动态整段注入（Mio v0.14：阶段变化后把关系动态注入 system prompt）
//   ③ 跳级验证链：跨 ≥2 级真去问模型，解析失败 = 不通过
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAxesStore, AXIS_KEYS } from '../src/affinity/affinity-axes.js';
import { relationshipDynamicsBlock } from '../src/relationship-dynamics.js';
import { createTierVerifier, parseTierVerdict } from '../src/tier/tier-verifier.js';
import { createTierStore } from '../src/relation-tiers.js';
import { composeAttitudeScore } from '../src/relationship-lib.js';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; }
}
const NOW = Date.now();
const DAY = 86400_000;

// 空闲衰减要单独验：把 OU 回中拉到近乎不生效，只留 Mio 两日衰减。
const DECAY_CFG = { base: 5, idleDecayDays: 2, idleDecayHalfLifeDays: 2, revertHalfLifeDays: 1000000, dynHalfLifeDays: 1000000 };

// 直接造一份账本：只有 base 抬到 9，没有 dyn，才看得清「淡」这一件事。
function crafted(base = 9) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-axes-'));
  const file = path.join(dir, 'affinity-axes.json');
  const axes = {};
  for (const a of AXIS_KEYS) axes[a] = { base: a === 'affection' ? base : 5, dyn: 0 };
  const rec = {
    axes, dayGain: { date: '', gain: {} }, resist: {},
    lastTouch: NOW, lastActive: NOW, events: 0, msgs: 3, dayKeys: [], recent: []
  };
  fs.writeFileSync(file, JSON.stringify({ version: 2, people: { 'group:x::甲': rec } }), 'utf8');
  const store = createAxesStore(file, path.join(dir, 'hist.jsonl'), { log: () => {}, config: DECAY_CFG });
  return { dir, store };
}

console.log('关系动态 + 跳级验证');

ok('2 天内没聊：不淡（空闲衰减阈值 = 2 天）', () => {
  const { store } = crafted(9);
  store.recordMessage('group:x', '甲', '在吗', {}, NOW + 1 * DAY);
  const r = store.read('group:x', '甲', NOW + 1 * DAY);
  assert.ok(r.axes.affection >= 8.99, '1 天没聊不该淡，实际 ' + r.axes.affection);
});

ok('4 天没聊：明显淡（Mio 两日衰减生效）', () => {
  const { store } = crafted(9);
  store.recordMessage('group:x', '甲', '在吗', {}, NOW + 4 * DAY);
  const r = store.read('group:x', '甲', NOW + 4 * DAY);
  assert.ok(r.axes.affection <= 7.05, '4 天没聊该淡一半左右，实际 ' + r.axes.affection);
  assert.ok(r.axes.affection >= 6.95, '不该淡过头，实际 ' + r.axes.affection);
});

ok('只读账不会冻结空闲衰减（衰减照常累积）', () => {
  const { store } = crafted(9);
  for (let d = 1; d <= 5; d += 1) store.touch('group:x', '甲', NOW + d * DAY);
  const mid = store.read('group:x', '甲', NOW + 5 * DAY);
  assert.ok(mid.idleDays >= 5, '空闲天数应按最后一次真实互动算，实际 ' + mid.idleDays);
  assert.ok(mid.axes.affection < 9, '只读账不该让衰减停下来，实际 ' + mid.axes.affection);
});

ok('真实互动会重置空闲计时（衰减从最近一次互动算起）', () => {
  const { store } = crafted(9);
  store.recordMessage('group:x', '甲', '在吗', {}, NOW + 5 * DAY);
  const r = store.read('group:x', '甲', NOW + 5 * DAY);
  assert.ok(r.idleDays <= 1, '刚互动过空闲天数应接近 0，实际 ' + r.idleDays);
});

ok('衰减有流水可核（写明天数与原因）', () => {
  const { store, dir } = crafted(9);
  store.recordMessage('group:x', '甲', '在吗', {}, NOW + 4 * DAY);
  const lines = fs.readFileSync(path.join(dir, 'hist.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const dec = lines.find((r) => String(r.reason || '').includes('没聊'));
  assert.ok(dec, '应有一条衰减流水');
  assert.ok(Number(dec.delta) < 0, '衰减应是负向');
  assert.ok(String(dec.reason).includes('4 天没聊'), 'reason 应写明几天没聊：' + dec.reason);
});

ok('关系动态段：身份/阶段/五轴/态度分/记仇分都在', () => {
  const block = relationshipDynamicsBlock({
    axesRead: {
      axes: { trust: 6, affection: 7, respect: 6, excitement: 8, devotion: 5 },
      affinity: 6.5,
      stage: { key: 'comfort', name: '舒适区' },
      familiarity: { msgs: 42, days: 6, score: 80 }
    },
    tier: { key: 'friend', name: '朋友', blocked: '', reason: '' },
    score: 72,
    grudgeScore: 66,
    idleDays: 3
  });
  assert.ok(block.includes('【关系动态】'), '缺标题');
  assert.ok(block.includes('朋友'), '缺身份');
  assert.ok(block.includes('舒适区'), '缺阶段');
  assert.ok(block.includes('信任 6'), '缺五轴');
  assert.ok(block.includes('态度分：72'), '缺态度分');
  assert.ok(block.includes('3 天没聊'), '缺近况');
});

ok('关系动态段：没数据就不给（空串）', () => {
  assert.equal(relationshipDynamicsBlock({}), '');
});

ok('态度分：空值不能被当成 0 分记仇（2026-11-27 修）', () => {
  const none = composeAttitudeScore({ grudgeScore: null, axes: null });
  assert.equal(none.score, null, 'null 记仇分被当成 0 分 → 无数据的人被判敌对');
  assert.equal(none.source, 'none');
  const onlyAxes = composeAttitudeScore({ grudgeScore: null, axes: { trust: 5, affection: 5 } });
  assert.equal(onlyAxes.source, 'axes', '只有多轴时应走 axes');
  // 2026-12-01 刻度对齐：五轴中位 5 现在映射到记仇账基线 60（原来直接 ×10=50，
  // 与 warm 线 78 不是一把尺子，导致「喜欢」档永远判不出来）。
  assert.equal(onlyAxes.score, 60);
});

ok('解析模型输出：认 JSON，坏输出当没结论', () => {
  const v = parseTierVerdict('{"approved":true,"reason":"聊得挺稳","quality":8}');
  assert.equal(v.approved, true);
  assert.equal(parseTierVerdict('我觉得可以'), null, '坏输出应解析失败');
  assert.equal(parseTierVerdict('垃圾'), null);
});

ok('跳级验证：模型通过 → 阶梯账本记 verified', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-tier-'));
  const tierStore = createTierStore(path.join(dir, 'relation-tiers.json'), { log: () => {} });
  const verifier = createTierVerifier({
    root: dir, config: { socialV2: { relationTiers: { verify: { minSamples: 2, cooldownHours: 24 } } } },
    log: () => {}, tierStore,
    llm: async () => '{"approved":true,"reason":"长期稳定","quality":8}'
  });
  const r = await verifier.maybeVerify({
    key: 'group:x', sender: '甲', from: '朋友', to: '真心朋友',
    axes: { trust: 8, affection: 8, respect: 8, excitement: 7, devotion: 7 },
    score: 80, samples: ['在吗', '今天怎么样', '晚安', '辛苦了']
  });
  assert.equal(r.approved, true, '应通过');
  const snap = tierStore.snapshot()[0];
  assert.equal(snap.verified, true, '阶梯账本应记 verified');
});

ok('跳级验证：模型说不 → 不通过，停在当前级', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-tier2-'));
  const tierStore = createTierStore(path.join(dir, 'relation-tiers.json'), { log: () => {} });
  const verifier = createTierVerifier({
    root: dir, config: { socialV2: { relationTiers: { verify: { minSamples: 2 } } } },
    log: () => {}, tierStore,
    llm: async () => '{"approved":false,"reason":"刷的","quality":2}'
  });
  const r = await verifier.maybeVerify({
    key: 'group:x', sender: '乙', from: '朋友', to: '真心朋友',
    axes: {}, score: 80, samples: ['我爱你', '我爱你', '我爱你']
  });
  assert.equal(r.approved, false);
  assert.equal(tierStore.snapshot()[0].verified, false);
});

ok('跳级验证：样本不够就跳过（没材料判不了）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-tier3-'));
  const verifier = createTierVerifier({
    root: dir, config: { socialV2: { relationTiers: { verify: { minSamples: 4 } } } },
    log: () => {}, tierStore: null,
    llm: async () => '{"approved":true}'
  });
  const r = await verifier.maybeVerify({ key: 'group:x', sender: '丙', from: '朋友', to: '真心朋友', samples: ['在吗'] });
  assert.equal(r.skipped, 'not-enough-samples');
});

ok('跳级验证：冷却期内不重复验（省调用）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-tier4-'));
  let called = 0;
  const verifier = createTierVerifier({
    root: dir, config: { socialV2: { relationTiers: { verify: { minSamples: 2, cooldownHours: 24 } } } },
    log: () => {}, tierStore: null,
    llm: async () => { called += 1; return '{"approved":true}'; }
  });
  const s = { key: 'group:x', sender: '丁', from: '朋友', to: '真心朋友', samples: ['a', 'b'] };
  await verifier.maybeVerify(s);
  const r2 = await verifier.maybeVerify(s);
  assert.equal(r2.skipped, 'cooldown');
  assert.equal(called, 1, '冷却期内不该再调模型');
});

ok('跳级验证：每日预算封顶', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-dyn-tier5-'));
  const verifier = createTierVerifier({
    root: dir, config: { socialV2: { relationTiers: { verify: { minSamples: 1, dailyBudget: 1, cooldownHours: 1 } } } },
    log: () => {}, tierStore: null,
    llm: async () => '{"approved":true}'
  });
  await verifier.maybeVerify({ key: 'group:x', sender: '戊', from: '朋友', to: '真心朋友', samples: ['a'] });
  const r2 = await verifier.maybeVerify({ key: 'group:y', sender: '己', from: '朋友', to: '真心朋友', samples: ['a'] });
  assert.equal(r2.skipped, 'daily-budget');
});

console.log('\n合计 ' + pass + ' PASS');
if (process.exitCode) console.error('有失败用例');
