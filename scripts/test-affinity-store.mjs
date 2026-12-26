// 好感账本 store 直测（2026-12-17）—— node --test scripts/test-affinity-store.mjs
//
// 为什么单独写一份：`test-affinity.mjs` 是脚本式断言，只打了纯函数和 record* 三个入口；
// 账本真正的落盘层（load/save/容量护栏/平滑推进/自然回落/markSeen/snapshot）此前
// 只被线上顺带跑到。12-17 把白盒纳入覆盖率批次后，这个模块的完整函数面第一次被计入，
// 函数覆盖从"看着 29%"变成"真的 20%"——差的那些函数就是这里补的对象。
//
// 全部用 mkdtemp 隔离，不碰真实账本，不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  AFFINITY_DEFAULTS, resolveAffinityConfig, createAffinityStore,
} from '../src/affinity/affinity-lib.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'affinity-store-'));
const acfg = resolveAffinityConfig(undefined);

test('没打过交道的人：scoreOf/displayOf 返回 null，且不凭空建记录', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'affinity.json'));
  assert.equal(store.scoreOf('group:1', 'nobody', acfg), null);
  assert.equal(store.displayOf('group:1', 'nobody', acfg), null);
  assert.deepEqual(store.snapshot().people, {});
});

test('记一条攻击：目标值立刻扣，平滑值还在原地，一天后才追下来', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'sub', 'affinity.json'); // 目录不存在 → save 必须自己建
  const events = [];
  const store = createAffinityStore(file, { onChange: (e) => events.push(e) });
  const t0 = 1_700_000_000_000;

  const hit = store.recordAttack('group:1', 'troll', {}, acfg, t0);
  assert.equal(hit.delta, -AFFINITY_DEFAULTS.attackPenalty);
  assert.equal(hit.score, AFFINITY_DEFAULTS.base - AFFINITY_DEFAULTS.attackPenalty);
  assert.ok(fs.existsSync(file), '父目录不存在时 save 也要能落盘');
  assert.equal(events.at(-1).type, 'target', '记攻击只能改目标值，不能立刻改 display');

  // 同一时刻读：零小时可推进，display 不动
  assert.equal(store.displayOf('group:1', 'troll', acfg, t0), AFFINITY_DEFAULTS.base);

  // 一小时后：降温按 coolPerHour 走一步，并且记一条 display 流水
  const t1 = t0 + HOUR;
  const shown = store.displayOf('group:1', 'troll', acfg, t1);
  assert.equal(shown, AFFINITY_DEFAULTS.base - AFFINITY_DEFAULTS.coolPerHour);
  const last = events.at(-1);
  assert.equal(last.type, 'display');
  assert.equal(last.cause, 'settle');
  assert.equal(last.from, AFFINITY_DEFAULTS.base);
  assert.equal(last.to, shown);
});

test('脏话档比普通攻击更狠，且两者都计进 attackTotal', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  const dirty = store.recordAttack('group:1', 'x', { dirty: true }, acfg, t0);
  assert.equal(dirty.delta, -AFFINITY_DEFAULTS.dirtyPenalty);
  const snap = store.snapshot();
  assert.equal(snap.people['group:1::x'].attackTotal, 1);
  assert.equal(snap.people['group:1::x'].score, AFFINITY_DEFAULTS.base - AFFINITY_DEFAULTS.dirtyPenalty);
});

test('哄有每日上限：一天内哄到上限就不再涨，第二天额度重置', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  // 先打到低分，腾出上涨空间
  store.recordAttack('group:1', 'y', { dirty: true }, acfg, t0);
  let gained = 0;
  for (let i = 0; i < 10; i += 1) {
    const r = store.recordKindness('group:1', 'y', acfg, t0 + i);
    gained += r.delta;
  }
  assert.equal(gained, AFFINITY_DEFAULTS.kindDailyCap, '当天最多只能靠哄回 kindDailyCap');
  const capped = store.recordKindness('group:1', 'y', acfg, t0 + 10);
  assert.equal(capped.delta, 0);
  assert.equal(capped.capped, true);

  const nextDay = store.recordKindness('group:1', 'y', acfg, t0 + DAY + 1);
  assert.equal(nextDay.delta, AFFINITY_DEFAULTS.kindGain, '跨天额度必须重置');
});

test('非夸正信号单独限流，不占哄的额度', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  store.recordAttack('group:1', 'z', { dirty: true }, acfg, t0);
  let total = 0;
  for (let i = 0; i < 10; i += 1) total += store.recordNurture('group:1', 'z', acfg, t0 + i).delta;
  assert.equal(total, AFFINITY_DEFAULTS.nurtureDailyCap);
  assert.equal(store.recordNurture('group:1', 'z', acfg, t0 + 10).delta, 0);
  // 哄的额度不受影响
  assert.equal(store.recordKindness('group:1', 'z', acfg, t0 + 11).delta, AFFINITY_DEFAULTS.kindGain);
});

test('settleAll 批量推进所有账目，并把变动的 key/sender 拆回来', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  store.recordAttack('group:1', 'p', {}, acfg, t0);
  store.recordAttack('group:2', 'q', {}, acfg, t0);
  const changed = store.settleAll(acfg, t0 + HOUR);
  assert.equal(changed.length, 2);
  assert.deepEqual(changed.map((c) => `${c.key}/${c.sender}`).sort(), ['group:1/p', 'group:2/q']);
  // 再跑一次：没有新的整小时，不该重复记流水
  assert.deepEqual(store.settleAll(acfg, t0 + HOUR), []);
});

test('markSeen 只更新已有账目的人，不新建记录', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  assert.equal(store.markSeen('group:1', 'stranger', t0), false);
  assert.deepEqual(store.snapshot().people, {}, '路过的群友不能把账本填满');
  store.recordAttack('group:1', 'known', {}, acfg, t0);
  assert.equal(store.markSeen('group:1', 'known', t0 + 5000), true);
  assert.equal(store.snapshot().people['group:1::known'].lastSeen, t0 + 5000);
});

test('自然回落按整天结算，且不会把记过仇的人重复加回去', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  store.recordAttack('group:1', 'r', { dirty: true }, acfg, t0);
  const after = AFFINITY_DEFAULTS.base - AFFINITY_DEFAULTS.dirtyPenalty;
  // 不到一天：不回落
  assert.equal(store.scoreOf('group:1', 'r', acfg, t0 + HOUR), after);
  // 三天：回 3 天 × driftPerDay
  const drifted = store.scoreOf('group:1', 'r', acfg, t0 + 3 * DAY);
  assert.equal(drifted, after + 3 * AFFINITY_DEFAULTS.driftPerDay);
  // 同一时刻再读：不该重复加（这是 11-26 修掉的"读一次加一次"）
  assert.equal(store.scoreOf('group:1', 'r', acfg, t0 + 3 * DAY), drifted);
  // 回落到基线就停
  assert.equal(store.scoreOf('group:1', 'r', acfg, t0 + 400 * DAY), AFFINITY_DEFAULTS.base);
});

test('账本读不动时按新账本处理，并把原因记进日志', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'broken.json');
  fs.writeFileSync(file, '{ this is not json', 'utf8');
  const logs = [];
  const store = createAffinityStore(file, { log: (m) => logs.push(m) });
  assert.deepEqual(store.snapshot().people, {});
  assert.equal(logs.length, 1);
  assert.match(logs[0], /账本读取失败/);
});

test('snapshot 是深拷贝：改返回值不影响内部账本', () => {
  const dir = tmpDir();
  const store = createAffinityStore(path.join(dir, 'a.json'));
  const t0 = 1_700_000_000_000;
  store.recordAttack('group:1', 's', {}, acfg, t0);
  const snap = store.snapshot();
  snap.people['group:1::s'].score = -999;
  assert.notEqual(store.snapshot().people['group:1::s'].score, -999);
});

test('容量护栏：超过 800 人时先删最久没记账的，不删刚来的', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'a.json');
  const people = {};
  for (let i = 0; i < 800; i += 1) {
    people[`group:1::old${i}`] = {
      score: 60, display: 60, displayAt: 1, lastTouch: 1_000 + i, lastSeen: 1_000 + i,
      lastAttack: 0, lastKind: 0, attackTotal: 0, kindTotal: 0, dayGain: { date: '2023-11-14', gain: 0 },
    };
  }
  fs.writeFileSync(file, JSON.stringify({ version: 1, people }), 'utf8');
  const store = createAffinityStore(file);
  store.recordKindness('group:2', 'fresh', acfg, 1_700_000_000_000);
  const snap = store.snapshot();
  const ids = Object.keys(snap.people);
  assert.equal(ids.length, 800, '护栏是上限，不是只留前十');
  assert.ok(ids.includes('group:2::fresh'));
  assert.ok(!ids.includes('group:1::old0'), '最久没记账的那个应该被挤掉');
  assert.ok(ids.includes('group:1::old799'));
});