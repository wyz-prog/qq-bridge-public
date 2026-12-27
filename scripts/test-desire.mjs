// 欲望账本回归：反复提、被拒记着、批准后排最久的、账本清理。
//
// 2026-12-06 修正后的判据：
//   · **没有** 7 天冷却、**没有**夜间禁言、**没有**事前审批拦截；
//   · 拒绝只记 remembered / deniedCount，不阻止她下一次再提；
//   · 批准后优先做最久的那件。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveDesireConfig, desirePaths, createDesire, shouldAskDesire,
  askDesire, decideDesire, expireDesires, availableDesires, completeDesire,
  readDesires, desireSummary
} from '../src/desire-lib.js';

const T = Date.parse('2026-12-06T23:30:00+08:00');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'desire-test-'));
}

test('① 新建与判重：同一件挂着的事不重复开账', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const a = createDesire(dir, { want: '想看看今天的科技新闻', why: '好奇', at: T }, { cfg });
  assert.equal(a.ok, true);
  assert.equal(a.duplicate, false);
  assert.equal(a.desire.status, 'pending');
  assert.equal(a.desire.askCount, 0);
  assert.equal(a.desire.remembered, false);

  const b = createDesire(dir, { want: '想看看今天的科技新闻。', at: T + 1000 }, { cfg });
  assert.equal(b.ok, true);
  assert.equal(b.duplicate, true);
  assert.equal(b.desire.id, a.desire.id);
  assert.equal(readDesires(dir).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('② 没有夜间禁言：23:30 也能提', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d = createDesire(dir, { want: '想听会儿歌', at: T }, { cfg }).desire;
  const check = shouldAskDesire(dir, { want: d.want, at: T }, { cfg });
  assert.equal(check.ok, true);
  const asked = askDesire(dir, d.id, { at: T }, { cfg });
  assert.equal(asked.ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('③ 没有 7 天冷却：被拒后可以立刻再提', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d = createDesire(dir, { want: '想去楼下走走', at: T }, { cfg }).desire;
  askDesire(dir, d.id, { at: T }, { cfg });
  const denied = decideDesire(dir, d.id, 'denied', { at: T + 1000, decidedBy: 'owner', note: '现在不行' }, { cfg });
  assert.equal(denied.ok, true);
  assert.equal(denied.desire.remembered, true);
  assert.equal(denied.desire.deniedCount, 1);

  // 下一秒就允许再提——代价感留在账本里，不是拦路闸。
  const check = shouldAskDesire(dir, { want: d.want, at: T + 2000 }, { cfg });
  assert.equal(check.ok, true);
  assert.equal(check.remembered, true);
  assert.equal(check.deniedCount, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('④ 同一请求允许反复提：askCount / lastAskedAt 逐次累积', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d = createDesire(dir, { want: '想买那本旧书', at: T }, { cfg }).desire;
  assert.equal(askDesire(dir, d.id, { at: T }, { cfg }).ok, true);
  assert.equal(askDesire(dir, d.id, { at: T + 60_000 }, { cfg }).ok, true);
  assert.equal(askDesire(dir, d.id, { at: T + 120_000 }, { cfg }).ok, true);
  const back = readDesires(dir)[0];
  assert.equal(back.askCount, 3);
  assert.equal(back.askedAt, T);
  assert.equal(back.lastAskedAt, T + 120_000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑤ 已批准的项都可用，不替她排先后', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d1 = createDesire(dir, { want: '想整理旧照片', at: T }, { cfg }).desire;
  const d2 = createDesire(dir, { want: '想学一个新菜', at: T + 1000 }, { cfg }).desire;
  const d3 = createDesire(dir, { want: '想去楼下走走', at: T + 2000 }, { cfg }).desire;
  decideDesire(dir, d1.id, 'granted', { at: T + 3000, decidedBy: 'owner' }, { cfg });
  decideDesire(dir, d2.id, 'granted', { at: T + 4000, decidedBy: 'owner' }, { cfg });
  decideDesire(dir, d3.id, 'denied', { at: T + 5000, decidedBy: 'owner' }, { cfg });

  // 只验证「已批准的都在可用集合里」，不断言数组顺序。
  const list = availableDesires(dir);
  assert.deepEqual(new Set(list.available.map((d) => d.id)), new Set([d1.id, d2.id]));

  const done = completeDesire(dir, d1.id, { at: T + 6000 }, { cfg });
  assert.equal(done.ok, true);
  assert.equal(done.desire.status, 'done');
  assert.deepEqual(availableDesires(dir).available.map((d) => d.id), [d2.id]);

  const bad = completeDesire(dir, d3.id, { at: T + 7000 }, { cfg });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /not-granted/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑥ 她不能自己批自己', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d = createDesire(dir, { want: '想换个头像', at: T }, { cfg }).desire;
  const bad = decideDesire(dir, d.id, 'granted', { at: T + 1000, decidedBy: 'self' }, { cfg });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'self-decision-forbidden');
  assert.equal(readDesires(dir)[0].status, 'pending');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑦ 长期没人回应的 pending 归档成 expired，不删历史', () => {
  const dir = tmp();
  const cfg = { desire: { ttlDays: 1 } };
  const d = createDesire(dir, { want: '想去看海', at: T }, { cfg }).desire;
  const r = expireDesires(dir, { at: T + 2 * 86400000 }, { cfg });
  assert.equal(r.expired, 1);
  const back = readDesires(dir)[0];
  assert.equal(back.id, d.id);
  assert.equal(back.status, 'expired');
  assert.equal(back.remembered, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑧ 总览：状态计数与可用集合', () => {
  const dir = tmp();
  const cfg = { desire: {} };
  const d1 = createDesire(dir, { want: '想听歌', at: T }, { cfg }).desire;
  const d2 = createDesire(dir, { want: '想散步', at: T + 1000 }, { cfg }).desire;
  const d3 = createDesire(dir, { want: '想整理照片', at: T + 2000 }, { cfg }).desire;
  decideDesire(dir, d1.id, 'denied', { at: T + 3000, decidedBy: 'owner' }, { cfg });
  decideDesire(dir, d3.id, 'granted', { at: T + 4000, decidedBy: 'owner' }, { cfg });
  const s = desireSummary(dir, { cfg });
  assert.equal(s.total, 3);
  assert.equal(s.byStatus.pending, 1);
  assert.equal(s.byStatus.denied, 1);
  assert.equal(s.byStatus.granted, 1);
  assert.equal(s.available, 1);
  assert.equal(s.availableDesires[0].id, d3.id);
  assert.equal(s.remembered, 1);
  // 不再有「下一件」这种替她排期的字段
  assert.equal('next' in s, false);
  assert.equal(resolveDesireConfig(cfg).enabled, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
