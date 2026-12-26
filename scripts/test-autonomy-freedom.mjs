// 自主自由度判据：心跳不再是「固定 30min + 每次必做」的打卡机。
// 目标：①醒来时间有界抖动（jitter）②醒来后他自己决定做不做（意愿）
//      ③连歇达上限强制动一下（防躺平）④总闸/熔断/在场/空转语义不被破坏
// 纯函数、零写盘。用命名空间 import，先红阶段函数不存在也不崩。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../src/autonomous/autonomous-scheduler-lib.js';

const { SCHEDULER_DEFAULTS, resolveSchedulerConfig, decideTick, nextHeartbeatDelay } = lib;
const BASE = 30 * 60_000;
const gate = (o = {}) => ({ enabled: true, maxHops: 8, idleSilentRounds: 3, heartbeatMs: BASE, ...o });

// ---------- F① 配置解析：jitter / willing 带默认值 ----------
test('F① resolveSchedulerConfig 解析 freedom 字段并带安全默认', () => {
  const d = resolveSchedulerConfig({});
  assert.equal(typeof d.jitterRatio, 'number', 'jitterRatio 有数值默认');
  assert.equal(typeof d.restStreakMax, 'number', 'restStreakMax 有数值默认');
  assert.equal(typeof d.actChance, 'number', 'actChance 有数值默认');
  assert.ok(d.jitterRatio >= 0 && d.jitterRatio <= 0.9, 'jitter 默认在安全区间');
  assert.ok(d.actChance > 0 && d.actChance <= 1, 'actChance 默认在 (0,1]');
  const c = resolveSchedulerConfig({ autonomous: { scheduler: { jitterRatio: 0.4, restStreakMax: 5, actChance: 0.5 } } });
  assert.equal(c.jitterRatio, 0.4);
  assert.equal(c.restStreakMax, 5);
  assert.equal(c.actChance, 0.5);
});

// ---------- F② 心跳抖动：落在有界区间、确定性可复现 ----------
test('F② nextHeartbeatDelay 落在 [base*(1-jitter), base*(1+jitter)]', () => {
  assert.equal(typeof nextHeartbeatDelay, 'function', '导出 nextHeartbeatDelay');
  for (let i = 0; i < 30; i++) {
    const at = BASE * (i + 1) + i * 12345;
    const d = nextHeartbeatDelay({ at, cfg: gate({ jitterRatio: 0.4 }) });
    assert.ok(d >= BASE * 0.6 - 1 && d <= BASE * 1.4 + 1, `第${i}次抖动 ${d} 落在 18~42min`);
  }
});

test('F③ nextHeartbeatDelay 确定性（同 at 同结果，不靠 Math.random）', () => {
  const a = { at: 1_700_000_000_000, cfg: gate({ jitterRatio: 0.5 }) };
  assert.equal(nextHeartbeatDelay(a), nextHeartbeatDelay(a), '同参数两次调用完全一致');
  assert.equal(nextHeartbeatDelay({ at: a.at, cfg: gate({ jitterRatio: 0 }) }), BASE, 'jitter=0 回退固定周期');
});

// ---------- F④ 意愿判定：可能「这轮不做」 ----------
test('F④ decideTick 加 mood 参数后可返回「想歇一轮」（tick=false 非故障）', () => {
  const r = decideTick({ presence: 'PRESENT', enabled: true, cfg: gate(), at: 1_700_000_000_111, mood: 0.95 });
  assert.equal(r.tick, false, 'mood 高于 actChance → 这轮想歇');
  assert.equal(r.rest, true, '带回 rest 标记供状态机记录');
  assert.match(r.reason, /想歇|安静待着|不派活/, 'reason 说明是自主选择休息');
});

// ---------- F⑤ 防躺平：连歇到上限必须动一下 ----------
test('F⑤ restStreak 达上限 → 即使 mood 低也强制派活', () => {
  const cfg = gate({ restStreakMax: 3 });
  const r = decideTick({ presence: 'PRESENT', enabled: true, cfg, at: 1_700_000_000_111, mood: 0.95, restStreak: 3 });
  assert.equal(r.tick, true, '连歇 3 轮后强制动一下');
  assert.match(r.reason, /连歇|歇够|该动一动/, 'reason 说明为何破例');
  const ok = decideTick({ presence: 'PRESENT', enabled: true, cfg, at: 1_700_000_000_111, mood: 0.95, restStreak: 2 });
  assert.equal(ok.tick, false, '未到上限仍可歇');
});

// ---------- F⑥ 不破坏既有硬闸门 ----------
test('F⑥ 总闸/熔断/空转/在场语义不被意愿判定破坏', () => {
  const cfg = gate();
  assert.match(decideTick({ enabled: false, cfg, mood: 0.1 }).reason, /总闸/);
  assert.match(decideTick({ hops: 8, enabled: true, cfg, mood: 0.1 }).reason, /熔断/);
  assert.match(decideTick({ idleRounds: 3, enabled: true, cfg, mood: 0.1 }).reason, /空转/);
  const inPlace = decideTick({ presence: 'PRESENT', enabled: true, cfg, mood: 0.1 });
  assert.equal(inPlace.tick, true, '在场且想动 → 仍派安静动作');
  assert.equal(inPlace.intrusiveAllowed, false, '在场侵入许可仍为 false');
});

// ---------- F⑦ mood 缺省时不改变旧行为（向后兼容） ----------
test('F⑦ 不传 mood 时按旧行为派活（现有调度器零回归）', () => {
  const r = decideTick({ presence: 'PRESENT', enabled: true, cfg: gate() });
  assert.equal(r.tick, true, '不带 mood 参数 → 行为与改动前一致');
});
