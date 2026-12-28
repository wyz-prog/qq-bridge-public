// 断连观测的 5 个场景（2026-12-27）。
//
// 为什么要单开这份：原来只有 test-cov-outage.mjs 的三条内存分支，测的都是
// 「同一进程里 noteDshDown → noteDshUp」。可现场最长的断档恰恰不在这条路上——
// 电脑一休眠（实测 12-24 那晚睡了 9 小时 30 分）、桥接一重启，downAt 内存变量
// 就随进程没了，getDshFailStreak() 从 0 起，`if (streak > 0)` 永不成立，
// noteDshUp 一次都不会被调用。她醒来读到的事件流里什么都没发生，
// 那是我们替她虚构的连续，不是她的。
//
// 本文件把 5 个场景各钉一条：抖动 / 进程内长断 / 跨进程长断 / 跨进程短断 / 不重放。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const O = await import('../src/dsh/dsh-outage.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outage-x-'));
const eventsFile = path.join(tmp, 'runtime-events.jsonl');
const stateFile = path.join(tmp, 'runtime-state.json');
const lastSeenFile = path.join(tmp, 'dsh-last-seen.json');

const readAll = () => (fs.existsSync(eventsFile)
  ? fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []);

test('场景1 抖动：进程内断开 30 秒，不记断档', () => {
  fs.rmSync(eventsFile, { force: true });
  O.resetForTest();
  O.noteDshDown(100_000);
  const r = O.noteDshUp(130_000, { eventsFile, stateFile });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too-short');
  assert.equal(readAll().length, 0, '短抖动不该在事件流里留痕');
});

test('场景2 进程内长断：断开 5 分钟，记一条 source=bridge-probe', () => {
  fs.rmSync(eventsFile, { force: true });
  O.resetForTest();
  O.noteDshDown(200_000);
  const r = O.noteDshUp(200_000 + 5 * 60_000, { eventsFile, stateFile, reason: '探活连续失败' });
  assert.equal(r.ok, true);
  const evs = readAll();
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'outage');
  assert.equal(evs[0].source_ref, 'bridge-probe');
  assert.equal(evs[0].from, 200_000);
});

test('场景3 电脑休眠 9.5 小时：靠落盘 lastSeen 补记', () => {
  fs.rmSync(eventsFile, { force: true });
  const sleptMs = 9.5 * 60 * 60_000;
  const wokeAt = 1_800_000_000_000;
  const sleptAt = wokeAt - sleptMs;
  fs.writeFileSync(lastSeenFile, JSON.stringify({ at: sleptAt }), 'utf8');
  const r = O.recoverOutageFromLastSeen(wokeAt, { lastSeenFile, eventsFile, stateFile });
  assert.equal(r.ok, true, '睡 9.5 小时必须补记');
  assert.equal(r.ms, sleptMs);
  assert.equal(r.from, sleptAt);
  assert.equal(r.to, wokeAt);
  const evs = readAll();
  assert.equal(evs.length, 1);
  assert.equal(evs[0].source_ref, 'last-seen-recovery');
  assert.equal(evs[0].from, sleptAt);
  assert.equal(evs[0].to, wokeAt);
  assert.equal(evs[0].ms, sleptMs);
});

test('场景4 重启后只断了一小会：lastSeen 在 20 秒前，不补记', () => {
  fs.rmSync(eventsFile, { force: true });
  const now = 1_800_000_000_000;
  fs.writeFileSync(lastSeenFile, JSON.stringify({ at: now - 20_000 }), 'utf8');
  const r = O.recoverOutageFromLastSeen(now, { lastSeenFile, eventsFile, stateFile });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too-short');
  assert.equal(readAll().length, 0, '重启几十秒不该当成她离开过');
});

test('场景5 不重放：内存路径与跨进程路径同一次断档只落一条', () => {
  fs.rmSync(eventsFile, { force: true });
  const from = 1_800_000_000_000;
  const to = from + 4 * 60 * 60_000; // 4 小时
  fs.writeFileSync(lastSeenFile, JSON.stringify({ at: from }), 'utf8');
  const a = O.recoverOutageFromLastSeen(to, { lastSeenFile, eventsFile, stateFile });
  assert.equal(a.ok, true);
  assert.equal(a.changed, true, '第一次必须真写进去');
  // 同一个 from 再补一次（模拟探活多跑一轮、或进程又重启一次）
  const b = O.recoverOutageFromLastSeen(to, { lastSeenFile, eventsFile, stateFile });
  assert.equal(b.changed, false, '同一个 from 不能写第二条');
  assert.equal(readAll().length, 1);
});

test('场景6 双写收敛：内存断档与跨进程补记同一次断档只落一条', () => {
  O.resetForTest();
  fs.rmSync(eventsFile, { force: true });
  const lastSeen = 1_800_000_000_000;      // 磁盘上上次在线（更早）
  const downAt = lastSeen + 30_000;        // 本进程首次失败时刻（更晚）
  const wokeAt = downAt + 4 * 60 * 60_000;
  fs.writeFileSync(lastSeenFile, JSON.stringify({ at: lastSeen }), 'utf8');
  O.noteDshDown(downAt);
  // health-check 首次探活成功顺序：先跨进程补记，再走内存恢复路径。
  const a = O.recoverOutageFromLastSeen(wokeAt, { lastSeenFile, eventsFile, stateFile });
  assert.equal(a.ok, true);
  assert.equal(a.changed, true, '补记必须真落一条');
  const b = O.noteDshUp(wokeAt, { eventsFile, stateFile });
  assert.equal(b.changed, false, '内存路径命中同一 dedupeKey，不得再写第二条');
  const evs = readAll();
  assert.equal(evs.length, 1, '同一次断档不能双写');
  assert.equal(evs[0].from, downAt, '两条路径起点对齐到 downAt');
  O.resetForTest();
});

test('读不到落盘文件时绝不抛，返回 no-last-seen', () => {
  const missing = path.join(tmp, 'never-written.json');
  assert.equal(O.readDshLastSeen({ lastSeenFile: missing }), 0);
  const r = O.recoverOutageFromLastSeen(Date.now(), { lastSeenFile: missing, eventsFile, stateFile });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-last-seen');
});

test('noteDshSeen 落盘最后一跳在线时间，30 秒内不重复写', () => {
  const f = path.join(tmp, 'seen-throttle.json');
  const t1 = 1_900_000_000_000;
  assert.equal(O.noteDshSeen(t1, { lastSeenFile: f }), t1);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).at, t1);
  // 10 秒后又探活成功：节流生效，盘上还是 t1
  O.noteDshSeen(t1 + 10_000, { lastSeenFile: f });
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).at, t1, '30s 内不该重写');
  // 31 秒后：写新值
  O.noteDshSeen(t1 + 31_000, { lastSeenFile: f });
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).at, t1 + 31_000, '过 30s 必须刷新');
  // 非法时间不落盘、返回 0
  assert.equal(O.noteDshSeen(NaN, { lastSeenFile: f }), 0);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).at, t1 + 31_000);
});

test('cleanup', () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
