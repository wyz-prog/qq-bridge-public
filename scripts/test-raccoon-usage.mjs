#!/usr/bin/env node
/** raccoon-usage.mjs 单测：账号号提取、账单汇总（含正负分离与跨天过滤）、表格合并。 */
import assert from 'node:assert/strict';
import { accountNo, bjDate, summarizeDay, mergeUsage } from '../src/raccoon/raccoon-usage.mjs';

let pass = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

test('账号号从 nickname 括号提取', () => {
  assert.equal(accountNo('RaccoonAva (6281)'), '6281');
  assert.equal(accountNo('RaccoonJoseph (6591)'), '6591');
  assert.equal(accountNo('无括号'), null);
});

test('北京时间按天归属（UTC+8 跨日）', () => {
  assert.equal(bjDate('2026-12-01T16:00:00Z'), '2026-12-02');
  assert.equal(bjDate('2026-12-01T15:59:00Z'), '2026-12-01');
});

test('账单汇总：消耗与赠送分开、跨天过滤', () => {
  const items = [
    { points: -36, created_at: '2026-12-01T10:00:00+08:00', event_name: '桌面端 LLM 对话消耗' },
    { points: -8, created_at: '2026-12-01T23:30:00+08:00', event_name: '桌面端 LLM 对话消耗' },
    { points: 300, created_at: '2026-12-01T00:08:14+08:00', event_name: '每日积分发放' },
    { points: -999, created_at: '2026-12-02T10:00:00+08:00', event_name: '桌面端 LLM 对话消耗' },
    { points: 'x', created_at: '2026-12-01T11:00:00+08:00' },
  ];
  assert.deepEqual(summarizeDay(items, '2026-12-01'), { consume: 44, grant: 300, count: 3 });
  assert.deepEqual(summarizeDay(items, '2026-12-02'), { consume: 999, grant: 0, count: 1 });
});

test('合并进表格行：只动浣熊且账号命中的行', () => {
  const rows = [
    { platform: '浣熊', account: '6281', balance: 6513, delta: null },
    { platform: '浣熊', account: '6591', balance: 6527, delta: null },
    { platform: 'MiniMax', account: '152', balance: 710.6, delta: null },
  ];
  mergeUsage(rows, {
    '6281': { consume: 8, grant: 300, todayConsume: 888, count: 5 },
  });
  assert.equal(rows[0].usage, 8);
  assert.equal(rows[0].usageGrant, 300);
  assert.equal(rows[0].usageSource, '账单');
  assert.equal(rows[0].usageToday, 888);
  assert.equal(rows[1].usage, undefined, '无账单的浣熊行不应被填');
  assert.equal(rows[2].usage, undefined, '非浣熊行不应被动');
});

if (!process.exitCode) console.log(`\n${pass}/${pass} PASS`);
