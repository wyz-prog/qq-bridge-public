// 补的是变异冒烟里 model-prices 那 4 个「改了测试还全绿」的洞（2026-12-12 CI 明细：
// 第 423 行 `||`→`&&`、第 451 行 `!==`→`===`、第 514 行 `||`→`&&`）。
// 原有的 test-model-prices / -branches 覆盖的是正常路径，这几处正好都在"用户配置写歪了"的
// 边界上——写歪时静默用了半张表，账面上并不报错，只有断言盯着才不会退回去。
//
// 命名带 edges，是为了不和并行会话正在改的那两个测试文件抢同一份内容。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolvePriceTable, ratesAt, DEFAULT_PRICE_TABLE, PRICE_TABLE_VERSION,
} from '../src/model-prices.js';

test('覆盖项不是对象（字符串/数组）时整张回落到默认表，不许把它的字符当成配置键', () => {
  const asArray = resolvePriceTable(['a', 'b']);
  assert.equal('0' in asArray, false, '数组被当成了对象展开，会多出 "0"/"1" 这类键');
  assert.equal(asArray.version, PRICE_TABLE_VERSION);
  assert.deepEqual(asArray.peakWindows, DEFAULT_PRICE_TABLE.peakWindows);

  const asString = resolvePriceTable('oops');
  assert.equal('0' in asString, false, '字符串被展开成了逐字符键');
  assert.equal(asString.peakMultiplier, DEFAULT_PRICE_TABLE.peakMultiplier);
});

test('null / 数字 / 布尔也算「没给覆盖项」', () => {
  for (const bad of [null, undefined, 42, true]) {
    const t = resolvePriceTable(bad);
    assert.equal(t.unit, DEFAULT_PRICE_TABLE.unit, `${String(bad)} 不该改动 unit`);
    assert.equal(t.models.deepseekflash, undefined);
  }
});

test('version 给了非字符串（数字）时改回默认版本号，别把 number 带进报表', () => {
  const t = resolvePriceTable({ version: 20261212 });
  assert.equal(typeof t.version, 'string');
  assert.equal(t.version, PRICE_TABLE_VERSION);
  // 空字符串同理
  assert.equal(resolvePriceTable({ version: '' }).version, PRICE_TABLE_VERSION);
  // 正常的字符串版本号要保留（别把用户写的版本号也覆盖掉）
  assert.equal(resolvePriceTable({ version: '9.9.9' }).version, '9.9.9');
});

test('登记了 billing 的档，账本按登记的分类，不被「四价全 0」改判', () => {
  // 花积分档：四价全 0，但 billing=quota —— 不能因为零价就被算成 free/metered
  const quota = ratesAt('wps-lingxi/deepseek-v4.1-flash', 0);
  assert.equal(quota.billing, 'quota');

  // 免费档：没写 billing，四价全 0 → 'free'（早期这批没写 billing，被一律算成"按量付费"）
  const free = ratesAt('kilo-auto/free', 0);
  assert.equal(free.billing, 'free');

  // 真花钱的档：没写 billing 但价不为 0 → 'metered'
  const metered = ratesAt('deepseek-flash', 0);
  assert.equal(metered.billing, 'metered');

  // 没登记的档 → 'unknown'（保守按兜底价算钱，但不冒充已登记）
  assert.equal(ratesAt('never-heard-of-it/xx', 0).billing, 'unknown');
});