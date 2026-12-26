#!/usr/bin/env node
// test-affinity-drift.mjs — 自然回落（漂移）按天结算的回归测试（2026-11-26）
//
// 为什么要有这个文件：漂移原来**不推进锚点**，于是每读一次账就重复加一次漂移。
// 线上症状：衣衣 -30 被读 32 次后自己爬回 2 分、竹家的大肥鱼 41→60，
// 「记仇」的债在后台悄悄蒸发，而流水里一条记录都没有（漂移不发事件），查账像凭空消失。
// 一次性探针不够——要变成常驻防线。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAffinityStore, resolveAffinityConfig } from '../src/affinity/affinity-lib.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
let pass = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; }
}

const acfg = resolveAffinityConfig({});

function freshRecord(over = {}) {
  return {
    score: -30, display: -30, displayAt: Date.now(), lastTouch: 0, lastAttack: 0, lastKind: 0,
    attackTotal: 0, kindTotal: 0, dayGain: { date: '2026-11-25', gain: 0 }, ...over
  };
}
function makeStore(rec) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-drift-'));
  const file = path.join(dir, 'affinity.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, people: { 'group:x::甲': rec } }), 'utf8');
  return createAffinityStore(file, { log: () => {} });
}

console.log('好感度·自然回落');

const NOW = Date.now();

ok('连读多次只结算一次漂移（不按读次数结算）', () => {
  const store = makeStore(freshRecord({ lastTouch: NOW - 25 * HOUR }));
  const first = store.scoreOf('group:x', '甲', acfg, NOW);
  for (let i = 0; i < 20; i++) store.scoreOf('group:x', '甲', acfg, NOW);
  const last = store.scoreOf('group:x', '甲', acfg, NOW);
  assert.equal(first, -29, '第一次读应结算 1 天漂移');
  assert.equal(last, -29, '后续读不应重复加漂移（实测曾读到 +2 分）');
});

ok('跨 3 天按 3 天结算，且之后不再重复', () => {
  const store = makeStore(freshRecord({ lastTouch: NOW - 3 * DAY - HOUR }));
  const s = store.scoreOf('group:x', '甲', acfg, NOW);
  assert.equal(s, -27, '3 天应回 3 分');
  assert.equal(store.scoreOf('group:x', '甲', acfg, NOW), -27, '重复读不应再加');
});

ok('不越基线', () => {
  const store = makeStore(freshRecord({ score: 58, lastTouch: NOW - 30 * DAY }));
  const s = store.scoreOf('group:x', '甲', acfg, NOW);
  assert.equal(s, 60, '最多回到基线 60');
});

ok('新事件按「先结算旧漂移、再扣分」结算，不回补已过天数', () => {
  // 语义：漂移是「恨意随时间淡」，所以事件发生前应先把已过天数结算掉（-30 + 10 = -20），
  // 再扣这一次的 14 分 → -34。关键不是"扣完 14"，而是**漂移不能被重复结算**（否则同一条债
  // 会被读多少次就淡多少）。
  const store = makeStore(freshRecord({ lastTouch: NOW - 10 * DAY }));
  store.recordAttack('group:x', '甲', { dirty: false }, acfg, NOW);
  const rec = store.snapshot().people['group:x::甲'];
  assert.equal(rec.score, -34, '应结算 10 天漂移后扣 14 分');
  assert.ok(rec.driftAt, '应记录已结算到哪天');
  // 再读多次：分数不能再动（这正是线上「-30 悄悄爬回 2」的根因）
  for (let i = 0; i < 10; i++) store.scoreOf('group:x', '甲', acfg, NOW);
  assert.equal(store.scoreOf('group:x', '甲', acfg, NOW), -34, '重复读不应再淡');
});

ok('低于基线才漂移，高于基线不动', () => {
  const store = makeStore(freshRecord({ score: 80, lastTouch: NOW - 10 * DAY }));
  assert.equal(store.scoreOf('group:x', '甲', acfg, NOW), 80);
});
