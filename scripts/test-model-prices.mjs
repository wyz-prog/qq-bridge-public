#!/usr/bin/env node
/**
 * test-model-prices.mjs — 计费口径（2026-12-11 补）。
 *
 * 这个模块算的是"花了多少钱"，而它此前一条直接测试都没有——只有别的测试顺带加载过它，
 * 函数覆盖 27%。算错钱不会抛异常、不会让测试变红，只会让账本慢慢失真，所以最需要钉住。
 *
 * 钉四类性质：
 *   ① 时间按**北京时间**判，不看运行机器的本地时区；周末与法定节假日一律不算高峰。
 *   ② DSH 原始键名与账本落盘键名都要认（只认一种会在"写盘→重载"时把花费读成 0）。
 *   ③ 用户自定义价目表缺 cacheWrite 时跟随 cacheMiss（否则会继承兜底模型的不相干价格，静默算错）。
 *   ④ 桶的加减不出现负数。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRICE_TABLE, CN_HOLIDAYS, beijingParts, isPeakAt, ratesAt,
  normalizeUsage, totalTokensOf, costOfBuckets, priceUsage, addBuckets, subBuckets,
  resolvePriceTable, ZERO_BUCKETS,
} from '../src/model-prices.js';

// 北京时间 2026-12-15（周二）10:00 / 13:00；2026-12-19 是周六
const bj = (m, d, h) => Date.UTC(2026, m - 1, d, h - 8, 0, 0);
const PEAK = bj(12, 15, 10);
const OFF = bj(12, 15, 13);
const WEEKEND = bj(12, 19, 10);

test('北京时间换算不依赖本机时区', () => {
  const p = beijingParts(0); // epoch：UTC 1970-01-01 00:00 = 北京 08:00
  assert.equal(p.date, '1970-01-01');
  assert.equal(p.clock, '08:00');
  assert.equal(p.weekday, 4, '1970-01-01 是周四');
});

test('高峰判定：工作日窗口内算高峰，周末/节假日/窗口外不算', () => {
  assert.equal(isPeakAt(PEAK), true);
  assert.equal(isPeakAt(OFF), false, '13:00 在两个窗口之间');
  assert.equal(isPeakAt(WEEKEND), false, '周六不算高峰');
  assert.equal(isPeakAt(bj(12, 15, 12)), false, '窗口是半开区间 [9,12)');
  const holiday = String(CN_HOLIDAYS[0]);
  const hm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(holiday);
  if (hm) {
    const at = Date.UTC(Number(hm[1]), Number(hm[2]) - 1, Number(hm[3]), 2, 0, 0); // 北京 10:00
    assert.equal(isPeakAt(at), false, `节假日 ${holiday} 不算高峰`);
  }
});

test('高峰单价 = 空闲单价 × peakMultiplier，未知模型标 estimated', () => {
  const peak = ratesAt('deepseek-flash', PEAK);
  const off = ratesAt('deepseek-flash', OFF);
  assert.equal(peak.tier, 'peak');
  assert.equal(off.tier, 'off');
  assert.equal(peak.cacheMiss, off.cacheMiss * DEFAULT_PRICE_TABLE.peakMultiplier);
  assert.equal(off.estimated, false);

  const unknown = ratesAt('不存在的模型', OFF);
  assert.equal(unknown.estimated, true, '走兜底必须标 estimated，别让人以为是准数');
  assert.equal(unknown.cacheMiss, off.cacheMiss);
});

test('usage 两种键名都认（写盘 → 重载不会把花费读成 0）', () => {
  const dsh = normalizeUsage({ inputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 10, outputTokens: 20 });
  assert.deepEqual(dsh, { cacheMiss: 100, cacheHit: 50, cacheWrite: 10, output: 20, reasoning: 0 });

  const ledger = normalizeUsage({ cacheMiss: 100, cacheHit: 50, cacheWrite: 10, output: 20 });
  assert.deepEqual(ledger, dsh);

  assert.deepEqual(normalizeUsage(null), { ...ZERO_BUCKETS });
  assert.equal(normalizeUsage({ inputTokens: -5 }).cacheMiss, 0, '负数按 0');
  assert.equal(normalizeUsage({ cacheMiss: 5, inputTokens: 100 }).cacheMiss, 5, '账本键优先');
  // 2026-12-12 补（变异冒烟抓出来的）：取键规则是"第一个**正数**"，0 视为没写、继续往后找。
  // 把 `v > 0` 改成 `v >= 0` 时上面几条全绿，因为没有任何一条给过"前一个键是 0"的输入。
  assert.equal(normalizeUsage({ cacheMiss: 0, inputTokens: 100 }).cacheMiss, 100, '账本键为 0 时继续看 DSH 键');
  assert.equal(normalizeUsage({ cacheHit: 0, cacheReadTokens: 50 }).cacheHit, 50, '缓存命中也一样');
});

test('计费：按百万 token 折算，分项之和等于合计', () => {
  const rates = ratesAt('deepseek-flash', OFF);
  const buckets = { cacheMiss: 2e6, output: 1e6 };
  const cost = costOfBuckets(buckets, rates);
  assert.equal(cost.cacheMiss, 2 * rates.cacheMiss);
  assert.equal(cost.output, rates.output);
  assert.equal(cost.total, cost.cacheMiss + cost.cacheHit + cost.cacheWrite + cost.output);

  const one = priceUsage(buckets, { model: 'deepseek-flash', at: OFF });
  assert.equal(one.cost.total, cost.total, 'priceUsage 只是 ratesAt + costOfBuckets 的组合');
});

test('桶的加减与求和', () => {
  const a = { cacheMiss: 3, cacheHit: 1, cacheWrite: 0, output: 2, reasoning: 0 };
  const b = { cacheMiss: 1, cacheHit: 1, cacheWrite: 5, output: 0, reasoning: 1 };
  assert.deepEqual(addBuckets(a, b), { cacheMiss: 4, cacheHit: 2, cacheWrite: 5, output: 2, reasoning: 1 });
  assert.deepEqual(subBuckets(a, b), { cacheMiss: 2, cacheHit: 0, cacheWrite: 0, output: 2, reasoning: 0 }, '下限为 0');
  assert.equal(totalTokensOf(a), 6);
});

test('自定义价目表：缺 cacheWrite 时跟随 cacheMiss，非法倍率回默认', () => {
  const t = resolvePriceTable({ peakMultiplier: 0, models: { 'my-model': { label: '我的', off: { cacheMiss: 3 } } } });
  assert.equal(t.peakMultiplier, 2, '0 不是合法倍率，回默认');
  assert.equal(t.models['my-model'].off.cacheWrite, 3, '没写 cacheWrite 就跟 cacheMiss');
  assert.equal(t.models['my-model'].label, '我的');
  // 内置条目仍是原值，但**不再是同一个对象**：resolvePriceTable 深拷 models，
  // 免得调用方改自己的表时把 DEFAULT_PRICE_TABLE 改脏（2026-12-11 补）。
  assert.deepEqual(t.models['deepseek-flash'], DEFAULT_PRICE_TABLE.models['deepseek-flash'], '内置条目仍在');
  assert.notEqual(t.models['deepseek-flash'], DEFAULT_PRICE_TABLE.models['deepseek-flash'], '是拷贝不是引用');
});

test('免费档不许走兜底价：label 带「免费」的条目必须四价全 0 且不是估计价', () => {
  // 2026-12-12：同一个坑第三次了。glm-4.5-flash 虚报 ¥2.64、glm-4-flash/250414 一天虚报
  // ¥23.80（占当日 89%）、modelscope 的 Intern-S2-Preview 一天虚报约 ¥2.9（群聊日预算才 ¥3）。
  // 共同因：免费档没登记 → ratesAt 回落到 fallbackModel（DeepSeek-V4.1-Flash ¥1/M）
  // → 账本记成真钱 → 闸门去限真正付费的档。这条断言就是不让它第四次发生。
  const at = OFF;
  const freeLabels = Object.entries(DEFAULT_PRICE_TABLE.models)
    .filter(([, v]) => typeof v?.label === 'string' && /免费/.test(v.label));
  assert.ok(freeLabels.length >= 5, `价表里应有多个免费档，实际 ${freeLabels.length}`);
  for (const [key, entry] of freeLabels) {
    const r = ratesAt(key, at);
    assert.equal(r.estimated, false, `${key} 是免费档，却仍在按 ${r.label} 的价估计`);
    for (const k of ['cacheHit', 'cacheMiss', 'cacheWrite', 'output']) {
      assert.equal(r[k], 0, `${key} 的 ${k} 应为 0，实际 ${r[k]}`);
    }
    assert.deepEqual(entry.off, { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }, `${key} 的价目应为四价全 0`);
  }
  // 魔搭这条单独点名：它不是"看起来免费"，是额度外直接 402 不产生账单。
  for (const m of ['Shanghai_AI_Laboratory/Intern-S2-Preview', 'ZhipuAI/GLM-5.2', 'Qwen/Qwen3.5-397B-A17B']) {
    assert.equal(ratesAt(m, at).estimated, false, `魔搭 ${m} 必须显式登记（否则按 DeepSeek 兜底价虚报）`);
    assert.equal(priceUsage({ cacheMiss: 64000, output: 500 }, { model: m, at }).cost.total, 0, `魔搭 ${m} 跑一步应为 ¥0`);
  }
});

test('积分档（billing quota）四价全 0、不按兜底价估计', () => {
  // 2026-12-22：loomy 直连档消耗讯飞侧积分额度，不是人民币；漏登记会回落兜底价虚报 ¥。
  const tier = 'loomy-direct/deepseek-v4-flash-0731';
  const entry = DEFAULT_PRICE_TABLE.models[tier];
  assert.ok(entry, `${tier} 必须在价表内显式登记`);
  assert.equal(entry.billing, 'quota', `${tier} 是积分档`);
  assert.deepEqual(entry.off, { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }, `${tier} 四价全 0`);
  const r = ratesAt(tier, OFF);
  assert.equal(r.estimated, false, `${tier} 不得按兜底价估计`);
  assert.equal(priceUsage({ cacheMiss: 64000, output: 500 }, { model: tier, at: OFF }).cost.total, 0, `${tier} 跑一步应为 ¥0`);
});