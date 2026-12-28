#!/usr/bin/env node
/**
 * test-model-prices-branches.mjs — 计费模块的条件分支（2026-12-11）。
 *
 * 主路已被 `test-model-prices.mjs` 走通（行 99%），但分支覆盖只有 47%。剩下的分支几乎全是
 * "**别人配置写错时**"的兜底：倍率填 0、单位填 0、fallbackModel 指向不存在的模型、
 * 自定义条目只写了 cacheMiss。这些分支平时不执行，一旦兜底写错，账本会静默按错误单价记账——
 * 没有报错、没有红灯，只有月底对不上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRICE_TABLE, PRICE_TABLE_VERSION, resolvePriceTable, isPeakAt, ratesAt,
  normalizeUsage, costOfBuckets, priceUsage, addBuckets, subBuckets,
} from '../src/model-prices.js';

const PEAK = Date.UTC(2026, 11, 15, 2, 0, 0); // 北京 12-15（周二）10:00
const OFF = Date.UTC(2026, 11, 15, 5, 0, 0); // 北京 13:00

test('resolvePriceTable：非对象输入一律回默认表（且是拷贝，不是同一个引用）', () => {
  for (const bad of [null, undefined, [], 'x', 42]) {
    const t = resolvePriceTable(bad);
    assert.equal(t.version, PRICE_TABLE_VERSION);
    assert.notEqual(t.models, DEFAULT_PRICE_TABLE.models, '必须深拷 models，否则改一处污染全局');
  }
  // 2026-12-12 补（变异冒烟抓出来的）：只断言 version/models 时，把 `!override || typeof !== 'object'
  // || Array.isArray` 改成 `&&` 仍然全绿——因为 `{...DEFAULT, ...'x'}` 会把字符串拆成数字键塞进表里，
  // 而上面三条断言看不见多出来的键。非对象输入必须**表结构也一模一样**，不许带额外的键。
  const clean = Object.keys(resolvePriceTable(null)).sort();
  for (const bad of [[], 'x', 42]) {
    assert.deepEqual(Object.keys(resolvePriceTable(bad)).sort(), clean, `非对象输入 ${JSON.stringify(bad)} 不许往表里塞额外键`);
  }
  // 合法自定义版本号必须被保留：`typeof merged.version !== 'string'` 改成 `===` 时版本会被重置，
  // 而这不影响任何金额，只能靠这条断言抓。
  assert.equal(resolvePriceTable({ version: 'v-test' }).version, 'v-test', '合法的自定义版本号不许被重置');
  const a = resolvePriceTable({ models: { x: { off: { cacheMiss: 1 } } } });
  a.models['deepseek-flash'].off.cacheMiss = 999;
  assert.equal(DEFAULT_PRICE_TABLE.models['deepseek-flash'].off.cacheMiss, 1, '默认表不能被改脏');
});

test('resolvePriceTable：非法兜底与非法倍率/单位都回默认', () => {
  const t = resolvePriceTable({ fallbackModel: '不存在的模型', peakMultiplier: -1, unit: 0, version: '' });
  assert.equal(t.fallbackModel, DEFAULT_PRICE_TABLE.fallbackModel);
  assert.equal(t.peakMultiplier, 2);
  assert.equal(t.unit, 1e6);
  assert.equal(t.version, PRICE_TABLE_VERSION);
});

test('resolvePriceTable：条目不是对象时跳过，不让它变成半个模型', () => {
  const t = resolvePriceTable({ models: { bad: 'not-an-object', ok: { off: { cacheMiss: 2 } } } });
  assert.equal(t.models.bad, undefined);
  assert.equal(t.models.ok.off.cacheMiss, 2);
});

test('ratesAt：空模型名回落到兜底模型，且缓存写入价缺失时跟随未命中价', () => {
  const t = resolvePriceTable({ models: { 'no-cw': { off: { cacheMiss: 5, cacheHit: 1, output: 2 } } } });
  const r = ratesAt('no-cw', OFF, t);
  assert.equal(r.cacheWrite, 5, '没配 cacheWrite 就跟 cacheMiss，别继承别的模型的价格');

  const empty = ratesAt('   ', OFF);
  assert.equal(empty.model, DEFAULT_PRICE_TABLE.fallbackModel);
  assert.equal(empty.estimated, true);
});

test('ratesAt：计费类别三态（登记了没写 billing → metered，写了 → 原样，没登记 → unknown）', () => {
  // 2026-12-12 补（变异冒烟抓出来的）：`entry.billing || 'metered'` 改成 `&&` 后全绿，
  // 因为此前没有任何断言看 billing。这个字段决定账本把一笔两毛钱算成"花钱"还是"花积分"，
  // 错了不会报错，只会让日预算闸门对着不花钱的档限流。
  assert.equal(ratesAt('deepseek-flash', OFF).billing, 'metered', '登记了但没写 billing 的按 metered');
  assert.equal(ratesAt('qfmodel', OFF).billing, 'quota', '显式写了 billing 的原样带出');
  assert.equal(ratesAt('不存在的模型', OFF).billing, 'unknown', '没登记的档不许冒充 metered');
});

test('isPeakAt：非法时间/非法窗口不判高峰，节假日集合两种写法都认', () => {
  assert.equal(isPeakAt(NaN), false);
  assert.equal(isPeakAt(undefined), false);
  assert.equal(isPeakAt(PEAK, { ...DEFAULT_PRICE_TABLE, peakWindows: [[NaN, 12]] }), false, '窗口两端必须都是有限数');
  assert.equal(isPeakAt(PEAK, { ...DEFAULT_PRICE_TABLE, peakWeekdays: [] }), false);
  const asSet = { ...DEFAULT_PRICE_TABLE, holidays: new Set(DEFAULT_PRICE_TABLE.holidays) };
  assert.equal(isPeakAt(PEAK, asSet), true, 'holidays 传 Set 也要能判');
});

test('normalizeUsage：字符串数字也认，四舍五入到整数', () => {
  const b = normalizeUsage({ inputTokens: '123.6', outputTokens: '0.4' });
  assert.equal(b.cacheMiss, 124);
  assert.equal(b.output, 0, '0.4 四舍五入成 0（不是负数就是 0）');
});

test('costOfBuckets：空桶/缺字段都算 0，不抛错', () => {
  const rates = ratesAt('deepseek-flash', OFF);
  const empty = costOfBuckets(undefined, rates);
  assert.equal(empty.total, 0);
  const partial = costOfBuckets({ cacheMiss: 1e6 }, rates);
  assert.equal(partial.total, rates.cacheMiss);
});

test('priceUsage：不传参数也能跑（模型回落、时间当非高峰）', () => {
  const r = priceUsage({ output: 1e6 });
  assert.equal(r.rates.tier, 'off');
  assert.equal(r.rates.model, DEFAULT_PRICE_TABLE.fallbackModel);
  assert.equal(r.cost.total, r.rates.output);
});

test('桶加减：缺参数当 0，减法不出现负数', () => {
  assert.deepEqual(addBuckets(undefined, undefined), { cacheMiss: 0, cacheHit: 0, cacheWrite: 0, output: 0, reasoning: 0 });
  const s = subBuckets({ cacheMiss: 1 }, { cacheMiss: 5, output: 2 });
  assert.equal(s.cacheMiss, 0);
  assert.equal(s.output, 0);
});