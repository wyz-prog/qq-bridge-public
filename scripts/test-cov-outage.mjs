// test-cov-outage — src/dsh/dsh-outage.mjs 的三条判定分支直测。
//
// 为什么单开一份：这个模块 71 行、只被 test-runtime-event-sourcing.mjs 顺带碰到，
// CI 里行覆盖 60.29→57.75（跌 1.8 行）。跌的不是逻辑变复杂，而是「太短不记」
// 与「记账失败吞掉」这两个分支没人走。两者都是边界，靠重测试永远撞不到。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outage-'));
const eventsFile = path.join(tmp, 'runtime-events.jsonl');
const stateFile = path.join(tmp, 'runtime-state.json');

const O = await import('../src/dsh/dsh-outage.mjs');

test('没断档就报恢复：no-down，且不动 downAt', () => {
  O.resetForTest();
  const r = O.noteDshUp(1_700_000_000_000, { eventsFile, stateFile });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-down');
  assert.equal(O.getDownSince(), 0);
});

test('noteDshDown 记第一次，重复调用不把起点往后推', () => {
  O.resetForTest();
  assert.equal(O.noteDshDown(1_000), 1_000);
  assert.equal(O.noteDshDown(9_999), 1_000); // 断档起点要早
  assert.equal(O.getDownSince(), 1_000);
  O.resetForTest();
  assert.equal(O.getDownSince(), 0);
});

test('noteDshDown 收到非法时间就回落到 now（不能记成 0）', () => {
  O.resetForTest();
  const t = O.noteDshDown(NaN);
  assert.ok(t > 0);
  O.resetForTest();
  assert.ok(O.noteDshDown(-1) > 0);
  O.resetForTest();
});

test('断档短于阈值不记账：too-short 带 ms/from/to，事件文件不产生', () => {
  O.resetForTest();
  O.noteDshDown(5_000);
  const r = O.noteDshUp(5_000 + 59_999, { eventsFile, stateFile });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too-short');
  assert.equal(r.ms, 59_999);
  assert.equal(r.from, 5_000);
  assert.equal(r.to, 5_000 + 59_999);
  assert.equal(fs.existsSync(eventsFile), false);
});

test('断档够长就落一条 outage：字段齐、dedupeKey 按 from 定、不写第二条', () => {
  O.resetForTest();
  O.noteDshDown(10_000);
  const to = 10_000 + 60_001;
  const r = O.noteDshUp(to, { eventsFile, stateFile, reason: '探活三次不通' });
  assert.equal(r.ok, true);
  assert.equal(r.ms, 60_001);
  assert.equal(r.from, 10_000);
  const lines = fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean);
  const ev = JSON.parse(lines[lines.length - 1]);
  assert.equal(ev.type, 'outage');
  assert.equal(ev.status, 'observed');
  assert.equal(ev.from, 10_000);
  assert.equal(ev.to, to);
  assert.equal(ev.ms ?? r.ms, 60_001);
  assert.equal(ev.source_ref, 'bridge-probe');
  assert.equal(ev.dedupeKey, 'outage:10000');
  assert.equal(ev.reason, '探活三次不通');
  assert.equal(O.getDownSince(), 0, '恢复后要把 downAt 清掉');
});

test('记账本身抛错要吞掉并回 error:，不能让探活崩', () => {
  O.resetForTest();
  O.noteDshDown(20_000);
  // 把事件路径指到一个目录：写 jsonl 必然失败
  const r = O.noteDshUp(20_000 + 60_001, { eventsFile: tmp, stateFile });
  assert.equal(r.ok, false);
  assert.match(r.reason, /^error:/);
  assert.equal(r.ms, 60_001);
  assert.equal(O.getDownSince(), 0);
});

test('cleanup', () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});