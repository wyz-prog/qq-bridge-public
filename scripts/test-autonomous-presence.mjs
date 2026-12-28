// M1 presence 分层判定的判据（纯函数，注入假信号，不碰真实输入）。
// 目标：3min 疑似 / 20min 确认离开分层；回合在途只在「键鼠未到离场阈值」时不判离开；回来≤5s 归位窗口。
// TDD：先红（模块不存在），再实现。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESENCE_DEFAULTS, resolvePresenceConfig, classifyPresence,
  PRESENCE_STATES
} from '../src/autonomous/autonomous-presence-lib.js';

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
const cfg = resolvePresenceConfig({});
const sig = (over = {}) => ({ lastInputAt: T0, locked: false, roundActive: false, busyGapMin: 0, ...over });

test('resolvePresenceConfig：默认值 + clamp + false 关闭', () => {
  const d = resolvePresenceConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.suspectMs, PRESENCE_DEFAULTS.suspectMs);
  assert.equal(d.awayMs, PRESENCE_DEFAULTS.awayMs);
  const c = resolvePresenceConfig({ autonomous: { presence: {
    suspectMs: -1, awayMs: 99999999, returnGraceMs: 0
  } } });
  assert.ok(c.suspectMs >= 1000, 'suspectMs 有下限');
  assert.ok(c.awayMs <= 24 * 3600_000, 'awayMs 有上限');
  assert.ok(c.returnGraceMs >= 1000, 'returnGraceMs 有下限');
  const off = resolvePresenceConfig({ autonomous: { presence: false } });
  assert.equal(off.enabled, false);
});

test('刚有输入 → PRESENT', () => {
  const r = classifyPresence({ signals: sig(), prev: null, cfg, at: T0 + 1000 });
  assert.equal(r.state, 'PRESENT');
  assert.ok(r.idleMs < cfg.suspectMs);
});

test('空闲≥suspectMs → SUSPECT（疑似，不直接判离开）', () => {
  const at = T0 + cfg.suspectMs + 1000;
  const r = classifyPresence({ signals: sig(), prev: null, cfg, at });
  assert.equal(r.state, 'SUSPECT');
  assert.ok(r.idleMs >= cfg.suspectMs);
  assert.ok(r.idleMs < cfg.awayMs);
});

test('空闲≥awayMs 且无回合在途 → AWAY（确认离开）', () => {
  const at = T0 + cfg.awayMs + 1000;
  const r = classifyPresence({ signals: sig(), prev: null, cfg, at });
  assert.equal(r.state, 'AWAY');
});

test('回合在途 + 键鼠未到离场阈值 → PRESENT（防误触发）', () => {
  const at = T0 + cfg.suspectMs + 1000;
  const r = classifyPresence({
    signals: sig({ roundActive: true, busyGapMin: 0 }),
    prev: null, cfg, at
  });
  assert.equal(r.state, 'PRESENT', '人可能还在，回合在途时不判离开');
  assert.match(r.why, /在途/);
});

test('回合在途但键鼠空闲 ≥ awayMs → 仍判 AWAY（机器忙 ≠ 人在）', () => {
  // 2026-12-07 用户指出：QQ 有消息不等于人在电脑前。
  // 无条件一票否决会让离场永久锁死（她自己发言也刷 roundActive），故只防 idle < awayMs。
  const at = T0 + cfg.awayMs + 60_000;
  const r = classifyPresence({
    signals: sig({ roundActive: true, busyGapMin: 0 }),
    prev: null, cfg, at
  });
  assert.equal(r.state, 'AWAY', '键鼠已空闲超 20min，桥接在跑回合也判离开');
});

test('回合在途信号缺失时，用 busyGapMin 兜底判定', () => {
  // roundActive=null 但 busyGapMin 很大 → 桥接确实长时间没活动
  const at = T0 + cfg.awayMs + 1000;
  const r = classifyPresence({
    signals: sig({ roundActive: null, busyGapMin: cfg.awayMs / 60000 + 1 }),
    prev: null, cfg, at
  });
  assert.equal(r.state, 'AWAY', 'roundActive 缺失时按 busyGapMin 判');
});

test('锁屏本身不提前判 AWAY —— 仍需满足空闲时长', () => {
  const at = T0 + cfg.suspectMs + 1000;
  const r = classifyPresence({ signals: sig({ locked: true }), prev: null, cfg, at });
  assert.equal(r.state, 'SUSPECT', '锁屏 3min 仍只是疑似');
});

test('AWAY → 检测到输入 → RETURNED', () => {
  const prev = { state: 'AWAY', since: T0, why: '确认离开' };
  // 关键：lastInputAt 就在当下（人刚碰了键鼠），不是 T0
  const now = T0 + cfg.awayMs + 1000;
  const r = classifyPresence({ signals: sig({ lastInputAt: now - 500 }), prev, cfg, at: now });
  assert.equal(r.state, 'RETURNED');
  assert.equal(r.changed, true);
  assert.match(r.why, /回来/);
});

test('RETURNED 在 grace 窗口内保持，超时回 PRESENT', () => {
  const prev = { state: 'RETURNED', since: T0, why: '回来' };
  const inWindow = classifyPresence({ signals: sig(), prev, cfg, at: T0 + cfg.returnGraceMs - 1000 });
  assert.equal(inWindow.state, 'RETURNED', 'grace 内保持归位态');
  const expired = classifyPresence({ signals: sig(), prev, cfg, at: T0 + cfg.returnGraceMs + 1000 });
  assert.equal(expired.state, 'PRESENT', '超时归位完成');
});

test('信号全缺失 → 保守 PRESENT（宁可不自主，不可误判离开）', () => {
  const r = classifyPresence({ signals: {}, prev: null, cfg, at: T0 });
  assert.equal(r.state, 'PRESENT');
  assert.match(r.why, /信号不足/);
  // null 会被 Number() 转成 0（=1970 时间戳），必须当无效信号，否则会算出 29940831 分钟空闲
  const nullInput = classifyPresence({ signals: { lastInputAt: null, roundActive: null }, prev: null, cfg, at: T0 });
  assert.equal(nullInput.state, 'PRESENT');
  assert.match(nullInput.why, /信号不足/);
});

test('状态迁移带 why/since/changed；同状态重复判定 changed=false', () => {
  const at = T0 + cfg.suspectMs + 1000;
  const first = classifyPresence({ signals: sig(), prev: null, cfg, at });
  assert.equal(first.changed, true);
  assert.equal(first.since, at);
  assert.ok(first.why.length > 0);
  const again = classifyPresence({ signals: sig(), prev: first, cfg, at: at + 1000 });
  assert.equal(again.changed, false, '同状态不重复迁移');
  assert.equal(again.since, first.since, 'since 保持首次进入时刻');
});

test('绝不抛错：坏信号/坏 prev 都返回结构化结果', () => {
  const bad = classifyPresence({ signals: { lastInputAt: 'x', roundActive: 'yes' }, prev: { state: '???' }, cfg, at: NaN });
  assert.ok(PRESENCE_STATES.includes(bad.state));
  assert.ok(typeof bad.why === 'string');
  const nullCfg = classifyPresence({ signals: sig(), cfg: null, at: T0 });
  assert.equal(nullCfg.state, 'PRESENT');
});
