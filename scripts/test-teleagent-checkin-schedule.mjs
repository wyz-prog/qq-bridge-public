import assert from 'node:assert/strict';
import {
  utc8DayKey, msSinceUtc8Midnight, inDailyWindow, msUntilNextDailyWindow,
  stampSaysDone, notaskBeforeWindow, decide, MAX_FAILS_PER_DAY,
} from '../src/teleagent-checkin-schedule.mjs';

let pass = 0;
const test = (name, fn) => { fn(); console.log('  ✓ ' + name); pass++; };
// UTC+8 定点：2026-12-02 08:59 / 09:00 / 23:59 / 次日 00:00
const at = (h, m = 0) => Date.parse(`2026-12-02T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`);

console.log('teleagent-checkin-schedule 单测');

test('UTC+8 日界：08:59 与 09:00 同为 12-02，次日 00:00 翻 12-03', () => {
  assert.equal(utc8DayKey(at(8, 59)), '2026-12-02');
  assert.equal(utc8DayKey(at(9)), '2026-12-02');
  assert.equal(utc8DayKey(at(23, 59)), '2026-12-02');
  assert.equal(utc8DayKey(Date.parse('2026-12-03T00:00:00+08:00')), '2026-12-03');
});

test('午夜毫秒：UTC+8 00:00 为 0，09:00 为 9h', () => {
  assert.equal(msSinceUtc8Midnight(Date.parse('2026-12-02T00:00:00+08:00')), 0);
  assert.equal(msSinceUtc8Midnight(at(9)), 9 * 3600_000);
});

test('inDailyWindow：08:59 false，09:00 true，跨天 00:00 false', () => {
  assert.equal(inDailyWindow(at(8, 59)), false);
  assert.equal(inDailyWindow(at(9)), true);
  assert.equal(inDailyWindow(Date.parse('2026-12-03T00:00:00+08:00')), false);
});

test('msUntilNextDailyWindow：08:59→1min，09:00→24h，23:59→9h1min', () => {
  assert.equal(msUntilNextDailyWindow(at(8, 59)), 60_000);
  assert.equal(msUntilNextDailyWindow(at(9)), 24 * 3600_000);
  assert.equal(msUntilNextDailyWindow(at(23, 59)), 9 * 3600_000 + 60_000);
});

test('stampSaysDone：只有 OK/CLAIMED 算真领到，NOTASK/DRYRUN/FAIL/UNVERIFIED 都不算', () => {
  const mk = (r) => ({ date: '2026-12-02', accounts: [{ result: r }] });
  for (const r of ['OK', 'CLAIMED']) assert.equal(stampSaysDone(mk(r), '2026-12-02'), true, r);
  for (const r of ['NOTASK', 'DRYRUN', 'FAIL', 'UNVERIFIED']) assert.equal(stampSaysDone(mk(r), '2026-12-02'), false, r);
  assert.equal(stampSaysDone(mk('OK'), '2026-12-01'), false, '日期不符');
  assert.equal(stampSaysDone({ date: '2026-12-02', accounts: [] }, '2026-12-02'), false, '空列表');
  // 09:00 前 NOTASK + 09:00 后 OK 混排：有一个没领到就不算全办完
  assert.equal(stampSaysDone({ date: '2026-12-02', accounts: [{ result: 'NOTASK' }, { result: 'OK' }] }, '2026-12-02'), false, '混排');
});

test('notaskBeforeWindow：09:00 前全 NOTASK → true，09:00 后 → false', () => {
  const accs = [{ result: 'NOTASK' }, { result: 'NOTASK' }];
  assert.equal(notaskBeforeWindow(accs, at(8)), true);
  assert.equal(notaskBeforeWindow(accs, at(9)), false);
  assert.equal(notaskBeforeWindow([{ result: 'OK' }], at(8)), false);
});

test('decide 跨天：闸门日不符 → 重置并放行', () => {
  const d = decide({ day: '2026-12-01', fails: 3, done: true, stamp: {}, now: at(9) });
  assert.equal(d.run, true);
  assert.deepEqual(d.gate, { day: '2026-12-02', fails: 0, done: false });
});

test('decide 闸门文件缺失（day undefined）+ 今天已真领到 → 仍停签，不误重试', () => {
  const stamp = { date: '2026-12-02', accounts: [{ result: 'OK' }, { result: 'CLAIMED' }] };
  const d = decide({ day: undefined, fails: 0, done: false, stamp, now: at(10), why: '启动' });
  assert.equal(d.run, false);
  assert.equal(d.reason, '当天已成功');
  assert.deepEqual(d.gate, { day: '2026-12-02', fails: 0, done: true });
});

test('decide 当天已成功（闸门 done 或戳文件）→ 停', () => {
  assert.equal(decide({ day: '2026-12-02', fails: 0, done: true, stamp: {}, now: at(9) }).run, false);
  const stamp = { date: '2026-12-02', accounts: [{ result: 'OK' }, { result: 'CLAIMED' }] };
  assert.equal(decide({ day: '2026-12-02', fails: 0, done: false, stamp, now: at(9) }).run, false);
});

test(`decide 失败 ${MAX_FAILS_PER_DAY} 次封顶 → 停`, () => {
  const d = decide({ day: '2026-12-02', fails: MAX_FAILS_PER_DAY, done: false, stamp: {}, now: at(9) });
  assert.equal(d.run, false);
  assert.match(d.reason, /封顶/);
});

test('decide 09:00 前巡检 → 停；启动/定时不受限', () => {
  assert.equal(decide({ day: '2026-12-02', fails: 0, done: false, stamp: {}, now: at(8), why: '巡检' }).run, false);
  assert.equal(decide({ day: '2026-12-02', fails: 0, done: false, stamp: {}, now: at(8), why: '启动' }).run, true);
  assert.equal(decide({ day: '2026-12-02', fails: 0, done: false, stamp: {}, now: at(8), why: '09:00' }).run, true);
});

test('decide 正常放行 → gate 原样带出', () => {
  const d = decide({ day: '2026-12-02', fails: 1, done: false, stamp: {}, now: at(10), why: '巡检' });
  assert.equal(d.run, true);
  assert.deepEqual(d.gate, { day: '2026-12-02', fails: 1, done: false });
});

console.log(`\n${pass}/${pass} PASS`);
