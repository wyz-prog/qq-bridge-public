#!/usr/bin/env node
// test-doubao-checkin-schedule.mjs — 豆包签到接入 DSH 链的闸门 + 防封轮换判据。
// 社区共识（dsh-doubao-signin / doubaowork-connect / Doubao Dock / tututashu）：
//   ① 账号级错误才换号，网络错与参数错不换；② 分级冷却；
//   ③ UTC+8 日界幂等；④ 三时机（启动补签/每日定时/巡检兜底）。
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD = await import(pathToFileURL(path.join(ROOT, 'src', 'doubao-checkin-schedule.mjs')).href);

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};
const C = (o) => MOD.classifyFailure(o);
const D = (o) => MOD.decide(o);
const NOW = Date.parse('2026-12-05T10:00:00+08:00');
const TODAY = '2026-12-05';
const doneStamp = { date: TODAY, results: [{ label: '豆包账号 1', status: 'success' }, { label: '豆包账号2', status: 'already' }] };

console.log('\n── 闸门（三时机共用）──');

check('当天已真签 → 三时机都不再跑（幂等）', () => {
  for (const why of ['启动', '10:00', '巡检']) {
    const d = D({ day: TODAY, fails: 0, done: true, stamp: doneStamp, now: NOW, why });
    assert.strictEqual(d.run, false, `${why} 不该跑`);
    assert.ok(d.reason.includes('已成功'));
  }
});

check('UTC+8 跨天 → 闸门归零并放行', () => {
  const d = D({ day: '2026-12-04', fails: 3, done: true, cooldownUntil: NOW + 9e6,
                stamp: { date: '2026-12-04', results: [] }, now: NOW, why: '启动' });
  assert.strictEqual(d.run, true);
  assert.ok(d.reason.includes('跨天'));
  assert.strictEqual(d.gate.fails, 0);
  assert.strictEqual(d.gate.cooldownUntil, 0);
});

check('当天失败 3 次封顶 → 不再骚扰上游', () => {
  const d = D({ day: TODAY, fails: 3, done: false, stamp: { date: TODAY, results: [] }, now: NOW });
  assert.strictEqual(d.run, false);
  assert.ok(d.reason.includes('封顶'));
});

check('冷却未到 → 不跑；冷却过了 → 放行', () => {
  const base = { day: TODAY, fails: 0, done: false, stamp: { date: TODAY, results: [] }, now: NOW };
  assert.strictEqual(D({ ...base, cooldownUntil: NOW + 60_000 }).run, false);
  assert.strictEqual(D({ ...base, cooldownUntil: NOW - 1 }).run, true);
});

check('签到窗前巡检不签（启动与定点不受此限）', () => {
  const early = Date.parse('2026-12-05T08:30:00+08:00');
  const base = { day: TODAY, fails: 0, done: false, stamp: { date: TODAY, results: [] }, now: early };
  assert.strictEqual(D({ ...base, why: '巡检' }).run, false);
  assert.strictEqual(D({ ...base, why: '启动' }).run, true);
  assert.strictEqual(D({ ...base, why: '09:30' }).run, true);
});

check('到下一个 UTC+8 09:30 的毫秒数为正且 < 24h', () => {
  const ms = MOD.msUntilNextDailyWindow(NOW);
  assert.ok(ms > 0 && ms < 24 * 3600_000, `实得 ${ms}`);
});

console.log('\n── 防封轮换（账号级错误才换号）──');

check('风控码 <qq-id> → 24h 熔断 + 换号', () => {
  const r = C([{ label: '豆包账号2', status: 'frozen', reason: '风控码 <qq-id>，熔断 24h' }]);
  assert.strictEqual(r.kind, 'risk');
  assert.strictEqual(r.cooldownMs, 24 * 3600_000);
  assert.strictEqual(r.switchAccount, true);
});

check('登录失效 12h / 人工验证 30min / 账号限流 3min', () => {
  assert.strictEqual(C([{ status: 'need-login', reason: '该槽位未登录' }]).cooldownMs, 12 * 3600_000);
  assert.strictEqual(C([{ status: 'frozen', reason: '页面要求人机验证' }]).cooldownMs, 30 * 60_000);
  assert.strictEqual(C([{ status: 'error', reason: '账号级限流 429' }]).cooldownMs, 3 * 60_000);
});

check('网络错 / 参数错 → 跨轮至少隔 1h（社区口径），不换号', () => {
  const net = C([{ label: '豆包账号2', status: 'error', reason: 'CDP 操作失败：ECONNRESET' }]);
  assert.strictEqual(net.kind, 'transient');
  // 社区口径（Doubao Dock 官方）：临时错误至少间隔 1 小时重试。脚本内单次 retry 另走
  // decideRotation 的 RETRY_SLEEP_MS=60s，两者解耦，别把这 1h 误用到单次重试上。
  assert.strictEqual(net.cooldownMs, 60 * 60_000);
  assert.strictEqual(net.switchAccount, false);
});

check('全成功 → 无冷却、不换号', () => {
  const r = C([{ label: '豆包账号 1', status: 'success' }, { label: '豆包账号2', status: 'success' }]);
  assert.strictEqual(r.kind, null);
  assert.strictEqual(r.cooldownMs, 0);
  assert.strictEqual(r.switchAccount, false);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
