// 单车道闸门判据（2026-12-14「不添堵」）：
// 并发只允许 1 个重动作；陈旧占位可接管；轻动作永不受阻；defer 的 waitMs 随时间单调递减。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HEAVY_ACTIONS, isHeavyAction,
  acquireHeavyLane, releaseHeavyLane, readHeavyLane, decideActionGate
} from '../src/autonomous/autonomous-lane-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lane-'));

test('L1 重动作集合只含仓库真实动作名（不臆造 web_open/browser/video/watch）', () => {
  for (const a of ['draw', 'sing', 'screenshot', 'web_read', 'open_app']) {
    assert.ok(HEAVY_ACTIONS.has(a), `${a} 应在重动作集合`);
    assert.ok(isHeavyAction(a));
  }
  for (const a of ['write_playground', 'list_windows', 'read_file']) {
    assert.ok(!isHeavyAction(a), `${a} 是本地轻操作，不入道`);
  }
  for (const ghost of ['web_open', 'browser', 'video', 'watch']) {
    assert.ok(!HEAVY_ACTIONS.has(ghost), `仓库没有 ${ghost}，不许臆造进集合`);
  }
});

test('L2 并发只允许 1 个重动作：占道后第二个重动作排队（acquired:false）', () => {
  const d = tmp();
  const now = 100_000;
  const first = acquireHeavyLane({ stateDir: d, action: 'draw', ttlMs: 300_000, now, owner: 'a' });
  assert.equal(first.acquired, true);
  const second = acquireHeavyLane({ stateDir: d, action: 'sing', ttlMs: 300_000, now: now + 1000, owner: 'b' });
  assert.equal(second.acquired, false);
  assert.equal(second.reason, 'lane-busy');
  assert.equal(second.lane.action, 'draw');
  // 轻动作不占道、也不受占道影响。
  const rel = releaseHeavyLane({ stateDir: d, owner: 'a' });
  assert.equal(rel.released, true);
  fs.rmSync(d, { recursive: true, force: true });
});

test('L3 陈旧占位可接管：过期后新持有者接管并记 staleTakeover:true', () => {
  const d = tmp();
  const now = 100_000;
  const old = acquireHeavyLane({ stateDir: d, action: 'draw', ttlMs: 1000, now, owner: 'old' });
  assert.equal(old.acquired, true);
  // 未过期：别人抢不到。
  const busy = acquireHeavyLane({ stateDir: d, action: 'sing', ttlMs: 1000, now: now + 500, owner: 'new' });
  assert.equal(busy.acquired, false);
  // 过期：接管成功。
  const takeover = acquireHeavyLane({ stateDir: d, action: 'sing', ttlMs: 1000, now: now + 2000, owner: 'new' });
  assert.equal(takeover.acquired, true);
  assert.equal(takeover.staleTakeover, true);
  assert.equal(takeover.lane.action, 'sing');
  assert.equal(takeover.lane.owner, 'new');
  fs.rmSync(d, { recursive: true, force: true });
});

test('L4 轻动作永不受阻：占道/前台忙/高 CPU 都 run', () => {
  const heldLane = { held: true, lane: { action: 'draw', expiresAt: 500_000 } };
  const fgBusy = { foreground: { class: 'active-heavy' } };
  const cases = [
    { action: 'write_playground', lane: heldLane, snapshot: fgBusy },
    { action: 'list_windows', lane: null, snapshot: { cpuPct: 90 } },
    { action: 'read_file', lane: heldLane, snapshot: { foreground: { class: 'meeting' } } }
  ];
  for (const c of cases) {
    const g = decideActionGate({ ...c, now: 100_000 });
    assert.equal(g.mode, 'run', `${c.action} 轻动作必须 run，实际 ${g.mode}（${g.reason}）`);
    assert.equal(g.waitMs, 0);
  }
});

test('L5 车道被占 → defer，waitMs 为剩余 ttl，且随时间单调递减', () => {
  const now = 100_000;
  const lane = { held: true, lane: { action: 'draw', expiresAt: now + 60_000 } };
  const g1 = decideActionGate({ action: 'sing', lane, now });
  assert.equal(g1.mode, 'defer');
  const g2 = decideActionGate({ action: 'sing', lane, now: now + 20_000 });
  assert.equal(g2.mode, 'defer');
  assert.ok(g2.waitMs < g1.waitMs, `waitMs 应单调递减：${g1.waitMs} → ${g2.waitMs}`);
  assert.equal(g1.waitMs, 60_000);
  assert.equal(g2.waitMs, 40_000);
});

test('L6 前台 active-heavy/meeting → defer 到下一个空档；media/light 不拦', () => {
  const base = { lane: null, now: 100_000, deferWaitMs: 300_000 };
  const game = decideActionGate({ ...base, action: 'draw', snapshot: { foreground: { class: 'active-heavy' } } });
  assert.equal(game.mode, 'defer');
  assert.equal(game.waitMs, 300_000);
  const meeting = decideActionGate({ ...base, action: 'draw', snapshot: { foreground: { class: 'meeting' } } });
  assert.equal(meeting.mode, 'defer');
  // media（看片）与 active-light 不 defer。
  const media = decideActionGate({ ...base, action: 'draw', snapshot: { foreground: { class: 'media' } } });
  assert.equal(media.mode, 'run');
  const light = decideActionGate({ ...base, action: 'draw', snapshot: { foreground: { class: 'active-light' } } });
  assert.equal(light.mode, 'run');
});

test('L7 车道空 + CPU 高于阈值 → run（高负载由外部降频，不在此拒绝）', () => {
  const g = decideActionGate({
    action: 'draw', lane: null, now: 100_000,
    snapshot: { cpuPct: 92, foreground: { class: 'active-light' } }
  });
  assert.equal(g.mode, 'run');
  assert.equal(g.waitMs, 0);
});

test('L8 只有 killSwitch/冻结 → block（接口留位，判定在调用方）', () => {
  const g = decideActionGate({ action: 'draw', lane: null, now: 100_000, blocked: true });
  assert.equal(g.mode, 'block');
  assert.equal(g.waitMs, 0);
});

test('L9 放道只放自己占的：owner 不符不动别人的车道', () => {
  const d = tmp();
  acquireHeavyLane({ stateDir: d, action: 'draw', ttlMs: 300_000, now: 100_000, owner: 'a' });
  const foreign = releaseHeavyLane({ stateDir: d, owner: 'b' });
  assert.equal(foreign.released, false);
  assert.equal(foreign.reason, 'not-owner');
  const held = readHeavyLane(d, 101_000);
  assert.equal(held.held, true);
  const own = releaseHeavyLane({ stateDir: d, owner: 'a' });
  assert.equal(own.released, true);
  assert.equal(readHeavyLane(d, 101_000).held, false);
  fs.rmSync(d, { recursive: true, force: true });
});
