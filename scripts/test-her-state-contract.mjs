#!/usr/bin/env node
// her.state.v1 契约回归（2026-12-28，第二版）。
//
// 【为什么要有它】她的状态以前没人定义：字段靠猜、脏数据没人管、缺数据显示成空。
// 第二版之所以改，是因为第一版照着 her/state.json 写字段，写完才发现那份 18 小时没被写过；
// 真正在用的 shared-runtime-state.json 里是 activity / presence / venue。这里锁死四件事：
//   1) 一份契约同时认两种形态（runtime 活的那份 / her 半死的那份）；
//   2) 空字段要能分成 design_only（设计过没接上）和 unavailable（这份里压根没这个概念）；
//   3) 未知字段软忽略、超长截断、类型错了按默认值，都不抛错；
//   4) 陈旧数据标 partial，不是"没有"。
//
// 用法：node --test scripts/test-her-state-contract.mjs   （exit 0 = 全过）

import test from 'node:test';
import assert from 'node:assert/strict';
import { HER_STATE_STATUS, validateHerState, describeHerState, herStateLine } from '../src/her-state-contract.js';

const S = HER_STATE_STATUS;
const NOW = 1798383620804 + 18 * 3600_000; // 比 herDoc.ts 晚 18 小时：正好复现"18 小时没写"

// 真实的 shared-runtime-state.json（2026-12-28 17:28 抓到的形状）
const runtimeDoc = {
  identity: '小吉', venue: 'qq', presence: 'PRESENT', generation: 31333,
  updatedAt: 1798450093315,
  fields: {},
  lastObservedAt: '2026-12-28T09:28:13.315Z',
  lastActionSucceeded: { action: '发消息', channel: 'group:<group-id>', at: 1796531728262 },
  lastOutage: { from: 1798449897949, to: 1798449976711, ms: 78762 },
};
// runtime 真实文件里 activity 在 fields 里，顶层没有；这里模拟"顶层有 activity"的形态
const runtimeWithActivity = { ...runtimeDoc, activity: '在游乐场写了一张便签' };

// 真实的 her/state.json（18 小时没写）
const herDoc = {
  ts: 1798383620804, doing: '', mood: '', plan: '', planFor: '',
  dayPlan: [], dayPlanFor: '', dayLoggedFor: '2026-12-27', pendingReflectFor: '',
  sleeping: false, sleepSince: 0,
};

test('runtime 形态：activity/presence 是 live，doing/mood 是 unavailable（这份里没这概念）', () => {
  const d = describeHerState(runtimeWithActivity, { now: NOW });
  assert.equal(d.shape, 'runtime');
  assert.equal(d.cells.activity.status, S.live);
  assert.equal(d.cells.presence.status, S.live);
  assert.equal(d.cells.venue.status, S.live);
  assert.equal(d.cells.doing.status, S.unavailable);
  assert.equal(d.cells.mood.status, S.unavailable);
  // 顶层没有 activity 时，是没接上（design_only），不是"她没在做事"
  assert.equal(describeHerState(runtimeDoc, { now: NOW }).cells.activity.status, S.designOnly);
});

test('her 形态：doing/mood/plan 空 → design_only（设计过没接上），不是 unavailable', () => {
  const d = describeHerState(herDoc, { now: NOW });
  assert.equal(d.shape, 'her');
  assert.equal(d.cells.doing.status, S.designOnly);
  assert.equal(d.cells.mood.status, S.designOnly);
  assert.equal(d.cells.sleeping.status, S.partial); // 18 小时前写的 → 陈旧
  assert.equal(d.cells.activity.status, S.unavailable);
});

test('陈旧数据标 partial，不是"没有"', () => {
  const old = { activity: '在写东西', updatedAt: NOW - 7 * 3600_000 };
  const d = describeHerState(old, { now: NOW });
  assert.equal(d.stale, true);
  assert.equal(d.cells.activity.status, S.partial);
  assert.equal(d.cells.activity.value, '在写东西'); // 值还在，只是旧
});

test('时间取 ts / updatedAt / lastObservedAt 里最新的那个', () => {
  const both = { ts: NOW - 10 * 3600_000, updatedAt: NOW - 1000, activity: '在' };
  assert.equal(describeHerState(both, { now: NOW }).ageMs, 1000);
  const isoOnly = { lastObservedAt: new Date(NOW - 5000).toISOString() };
  assert.equal(describeHerState(isoOnly, { now: NOW }).ageMs, 5000);
});

test('未知字段软忽略：警告但照收，不整份拒收', () => {
  const r = validateHerState({ doing: '写东西', 未来的字段: 1, another: 'x' });
  assert.equal(r.ok, true);
  assert.equal(r.normalized.doing, '写东西');
  assert.ok(r.warnings.some((w) => w.includes('未来的字段')));
});

test('不是对象 → 拒收但不抛错', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    const r = validateHerState(bad);
    assert.equal(r.ok, false);
    assert.ok(r.errors.length >= 1);
  }
});

test('超长字段截断并记警告；dayPlan 超量截断、非数组按空', () => {
  assert.equal(validateHerState({ doing: '啊'.repeat(200) }).normalized.doing.length, 120);
  assert.equal(validateHerState({ dayPlan: Array.from({ length: 20 }, (_, i) => `第${i}件`) }).normalized.dayPlan.length, 12);
  assert.deepEqual(validateHerState({ dayPlan: '不是数组' }).normalized.dayPlan, []);
  assert.deepEqual(validateHerState({ dayPlan: [{ text: '吃早饭' }] }).normalized.dayPlan, ['吃早饭']);
});

test('类型错了按默认值 + 警告，不抛错', () => {
  const r = validateHerState({ ts: '不是时间', sleeping: '是', sleepSince: -1 });
  assert.equal(r.normalized.sleeping, false);
  assert.equal(r.normalized.sleepSince, 0);
  assert.ok(r.warnings.length >= 2);
});

test('sleepSince:0 是合法值，不该报假警告（用真实文件跑出来的坑）', () => {
  assert.deepEqual(validateHerState({ sleepSince: 0 }).warnings, []);
});

test('嵌套对象只做浅校验：不是对象的忽略并警告，是对象的原样保留', () => {
  const r = validateHerState({
    lastActionSucceeded: '不是对象',
    lastOutage: { from: 1, to: 2, ms: 1 },
  });
  assert.equal(r.normalized.lastActionSucceeded, null);
  assert.deepEqual(r.normalized.lastOutage, { from: 1, to: 2, ms: 1 });
  assert.ok(r.warnings.some((w) => w.includes('lastActionSucceeded')));
});

test('schema 版本不对时记警告但仍尽力读', () => {
  const r = validateHerState({ schema: 'her.state.v0', doing: '在' });
  assert.equal(r.normalized.doing, '在');
  assert.ok(r.warnings.some((w) => w.includes('her.state.v0')));
});

test('什么都不记得的时间（没时间戳）不假装新鲜', () => {
  const d = describeHerState({ activity: '在' }, { now: NOW });
  assert.equal(d.ageMs, null);
  assert.equal(d.stale, false);
  assert.equal(d.cells.activity.status, S.live); // 有时间未知，但值是 live
});

test('一句话视图能分清「在干什么」和「设计过没接上」', () => {
  assert.match(herStateLine(runtimeWithActivity, { now: NOW }), /此刻：在游乐场写了一张便签/);
  const herLine = herStateLine(herDoc, { now: NOW });
  assert.match(herLine, /心情\/打算：设计过未接上/);
  assert.match(herLine, /没更新/); // 18 小时 → 要提示陈旧
});

test('这份状态里没有「她在做什么」时，明说没有，不显示空', () => {
  assert.match(herStateLine({ mood: '' }, { now: NOW }), /没有「她在做什么」/);
});
