// hops 归零判据：autoloop TTL 是「单次工作链预算」，不是全局计数器。
// 尾巴：hops 只涨不归零，撞 8 熔断后 decideTick 永远 fused→SKIP，自主永久停摆。
// 修法：按天归零（day 字段），跨天重新计数；旧状态无 day 视为新的一天。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../src/autonomous/autonomous-scheduler-lib.js';

const { rolloverHops, decideTick, resolveSchedulerConfig } = lib;
const gate = (o = {}) => ({ enabled: true, maxHops: 8, idleSilentRounds: 3, heartbeatMs: 1800000, ...o });
const day = (s) => new Date(s).toISOString().slice(0, 10);

// ---------- H① 导出存在 ----------
test('H① rolloverHops 已导出', () => {
  assert.equal(typeof rolloverHops, 'function', '导出 rolloverHops');
});

// ---------- H② 同一天不动 ----------
test('H② 同一天 hops 原样保留', () => {
  const at = Date.parse('2026-12-06T09:00:00Z');
  const state = { hops: 5, idleRounds: 1, restStreak: 2, day: day(at) };
  const out = rolloverHops(state, at);
  assert.deepEqual(out, state, '同日不改变计数');
});

// ---------- H③ 跨天归零 ----------
test('H③ 跨天 hops/idleRounds/restStreak 归零并写入新 day', () => {
  const at = Date.parse('2026-12-07T01:00:00Z');
  const state = { hops: 8, idleRounds: 5, restStreak: 3, day: '2026-12-06' };
  const out = rolloverHops(state, at);
  assert.equal(out.hops, 0, '跨天 hops 归零');
  assert.equal(out.idleRounds, 0, '空转轮归零');
  assert.equal(out.restStreak, 0, '连歇归零');
  assert.equal(out.day, day(at), '写入当天日期');
});

// ---------- H④ 旧状态无 day 视为新日、平滑归零 ----------
test('H④ 无 day 字段的旧状态视为新的一天', () => {
  const at = Date.parse('2026-12-06T12:00:00Z');
  const out = rolloverHops({ hops: 7, idleRounds: 0, restStreak: 0 }, at);
  assert.equal(out.hops, 0, '旧高危状态（hops=7）自动归零，避免立刻熔断');
  assert.equal(out.day, day(at));
});

// ---------- H⑤ 归零后能重新派活（打破永久停摆） ----------
test('H⑤ 归零后 decideTick 不再 fused', () => {
  const cfg = gate();
  const before = decideTick({ hops: 8, presence: 'PRESENT', enabled: true, cfg, mood: 0.1 });
  assert.equal(before.tick, false, '熔断态确实停派');
  assert.equal(before.fused, true);
  const after = decideTick({ hops: 0, presence: 'PRESENT', enabled: true, cfg, mood: 0.1 });
  assert.equal(after.tick, true, '归零后恢复派活');
});
