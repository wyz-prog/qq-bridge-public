// 醒的时机：事件驱动 + Hawkes 自激重尾采样（2026-12-08）
// 这套测试锁住四件事：兜底一定醒、夜间隔更长、刚发生事后更容易再醒、事件 30 秒内合并。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveClockConfig, currentIntensity, sampleGap, nextWakeAt,
  pushEvent, readEvents, latestEventAt, waitForWake, shouldWakeOnEvent
} from '../src/autonomous/autonomous-clock-lib.js';

const H = 3600000;
const at = (s) => new Date(`2026-12-08T${s}:00+08:00`).getTime();

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-'));
  return d;
}

test('C① 采样落在 [minGap, maxGap] 内，且能出现长尾（很久不做）', () => {
  const cfg = { autonomous: { clock: { baseGapMs: 45 * 60000, minGapMs: 90000, maxGapMs: 6 * H } } };
  const gaps = [];
  for (let i = 0; i < 400; i++) gaps.push(sampleGap({ at: at('12:00'), cfg, lastAt: 0, rand: () => (i + 0.5) / 400 }));
  assert.ok(Math.min(...gaps) >= 90000 - 1, '不得短于 minGap');
  assert.ok(Math.max(...gaps) <= 6 * H + 1, '不得长于 maxGap');
  const long = gaps.filter((g) => g > 2 * H).length;
  assert.ok(long > 0, '重尾要能采出 2 小时以上的空档，实际=' + long);
});

test('C② 自激：刚发生事后，下一次醒来明显更快', () => {
  const cfg = {};
  const cold = sampleGap({ at: at('12:00'), cfg, lastAt: at('12:00') - 5 * H, rand: () => 0.5 });
  const hot = sampleGap({ at: at('12:00'), cfg, lastAt: at('12:00') - 60000, rand: () => 0.5 });
  assert.ok(hot < cold / 2, `自激后应明显更短 cold=${Math.round(cold / 60000)}min hot=${Math.round(hot / 60000)}min`);
});

test('C③ 夜间背景强度更低（更少醒，但不是禁言）', () => {
  const cfg = {};
  const day = currentIntensity({ at: at('14:00'), cfg, lastAt: 0 });
  const night = currentIntensity({ at: at('02:00'), cfg, lastAt: 0 });
  assert.ok(night < day, '夜间事件率应更低');
  assert.ok(night > 0, '夜间不能归零——她可以醒，只是概率低');
});

test('C④ 兜底：最长 6 小时一定醒（rand 极小时也不会无限睡）', () => {
  const cfg = {};
  const gap = sampleGap({ at: at('12:00'), cfg, lastAt: 0, rand: () => 1e-12 });
  assert.ok(gap <= 6 * H + 1, 'gap=' + gap);
});

test('C⑤ 事件 30 秒内同类合并，不放大成几十次唤醒', () => {
  const root = tmp();
  const cfg = {};
  for (let i = 0; i < 5; i++) pushEvent({ root, cfg, at: at('12:00') + i * 2000, kind: 'group-message' });
  const rows = readEvents({ root, cfg });
  assert.equal(rows.length, 1, '应合并成 1 条');
  assert.equal(rows[0].n, 5);
  pushEvent({ root, cfg, at: at('12:05'), kind: 'group-message' });
  assert.equal(readEvents({ root, cfg }).length, 2, '过了窗口应新起一条');
  fs.rmSync(root, { recursive: true, force: true });
});

test('C⑥ 等待期间来了事件就提前醒，不等满整段', async () => {
  const root = tmp();
  const cfg = {};
  const file = path.join(root, 'state', 'autonomous', 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  let clock = at('12:00');
  const sleep = async (ms) => { clock += ms; };
  const now = () => clock;
  const p = waitForWake({
    delayMs: 2 * H, eventsFile: file, sinceAt: clock, pollMs: 15000,
    now, sleep, fsImpl: fs
  });
  // 模拟 20 秒后有人找她说话（私聊）。C⑥ 本意=事件能提前醒；
  // "群闲聊不唤醒"已由 C⑪/C⑫ 单锁，故这里用找她的事件作信号。
  clock += 20000;
  pushEvent({ root, cfg, at: clock, kind: 'direct-message', detail: { owner: true } });
  const r = await p;
  assert.equal(r.reason, 'event');
  assert.ok(r.delayMs <= 45000, '应在 45 秒内醒，实际=' + Math.round(r.delayMs / 1000) + 's');
  fs.rmSync(root, { recursive: true, force: true });
});

test('C⑨ 驱力只调频：劲头大醒得勤、满足够了醒得稀（不设阈值）', () => {
  const cfg = {};
  const mk = (drive) => {
    // 固定 rand，只让 drive 变，比较同一随机数下的间隔
    const gaps = [];
    for (let i = 0; i < 200; i++) gaps.push(sampleGap({ at: at('14:00'), cfg, lastAt: 0, rand: () => (i + 0.5) / 200, drive }));
    return gaps.reduce((a, b) => a + b, 0) / gaps.length;
  };
  const low = mk(0);
  const high = mk(1);
  assert.ok(high < low * 0.5, `劲头足时平均间隔应明显更短 low=${Math.round(low / 60000)}min high=${Math.round(high / 60000)}min`);
  const nocfg = mk(null);
  const base = mk(0.45);
  assert.ok(Math.abs(nocfg - base) / base < 0.25, '不传 drive 时与等效中间值接近，保持向后兼容');
});

test('C⑩ 没有事件时按采样时间走 timer，且 latestEventAt 可读', async () => {
  const root = tmp();
  const cfg = {};
  const file = path.join(root, 'state', 'autonomous', 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  let clock = at('12:00');
  const r = await waitForWake({
    delayMs: 60000, eventsFile: file, sinceAt: clock, pollMs: 15000,
    now: () => clock, sleep: async (ms) => { clock += ms; }, fsImpl: fs
  });
  assert.equal(r.reason, 'timer');
  assert.equal(latestEventAt({ root, cfg }), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

// 2026-12-11 意图过滤：别人在群里闲聊不该把她叫醒（叫醒就烧一次模型问"做不做"）。
test('C⑪ 意图过滤：找她的私聊/定向群消息才唤醒，普通群闲聊只记账不叫醒', () => {
  const cfg = {};
  // 别人在群里说话：记账可以，不值得唤醒
  assert.equal(shouldWakeOnEvent({ kind: 'group-message', detail: { owner: false } }, cfg), false, '群闲聊不叫醒');
  assert.equal(shouldWakeOnEvent({ kind: 'group-message', detail: { owner: false, directed: false } }, cfg), false, '未定向不叫醒');
  // 找她的：私聊、老大、群里定向@她 → 唤醒
  assert.equal(shouldWakeOnEvent({ kind: 'direct-message', detail: { owner: true } }, cfg), true, '私聊叫醒');
  assert.equal(shouldWakeOnEvent({ kind: 'group-message', detail: { owner: true } }, cfg), true, '老大在群里说话叫醒');
  assert.equal(shouldWakeOnEvent({ kind: 'group-message', detail: { owner: false, directed: true } }, cfg), true, '群里定向@她叫醒');
  // 未知事件保守放行（向后兼容，不因过滤把别的唤醒源弄丢）
  assert.equal(shouldWakeOnEvent({ kind: 'event', detail: {} }, cfg), true, '未知事件放行');
  // 关掉过滤时全部放行（默认行为可回退）
  const off = { autonomous: { clock: { intentFilter: false } } };
  assert.equal(shouldWakeOnEvent({ kind: 'group-message', detail: { owner: false } }, off), true, '关过滤后群闲聊也叫醒');
});

// 等待期间来了"不值得唤醒"的群闲聊 → 不提前醒，继续睡到下一个值得的事件或 timer。
test('C⑫ 群闲聊事件不触发提前醒', async () => {
  const root = tmp();
  const cfg = {};
  const file = path.join(root, 'state', 'autonomous', 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  let clock = at('12:00');
  const sleep = async (ms) => { clock += ms; };
  let woke = false;
  const p = waitForWake({
    delayMs: 5 * 60000, eventsFile: file, sinceAt: clock, pollMs: 15000,
    now: () => clock, sleep, fsImpl: fs
  }).then((r) => { woke = true; return r; });
  clock += 20000;
  pushEvent({ root, cfg, at: clock, kind: 'group-message', detail: { owner: false } });
  await sleep(20000);
  assert.equal(woke, false, '群闲聊不该提前唤醒');
  clock += 20000;
  pushEvent({ root, cfg, at: clock, kind: 'direct-message', detail: { owner: true } });
  const r = await p;
  assert.equal(r.reason, 'event', '找她的私聊应唤醒');
  assert.equal(r.event.kind, 'direct-message');
  fs.rmSync(root, { recursive: true, force: true });
});

test('C⑧ 配置越界会被夹住，不会被一条坏配置弄成「永不醒」', () => {
  const c = resolveClockConfig({ autonomous: { clock: { maxGapMs: 999999999, minGapMs: -5, baseGapMs: 1 } } });
  assert.ok(c.maxGapMs <= 48 * H);
  assert.ok(c.minGapMs >= 10000);
  assert.ok(c.baseGapMs >= 60000);
  const gap = sampleGap({ at: at('12:00'), cfg: { autonomous: { clock: { maxGapMs: 999999999 } } }, lastAt: 0, rand: () => 0.999 });
  assert.ok(gap <= 48 * H + 1);
  assert.ok(nextWakeAt({ at: 1000, cfg: {}, rand: () => 0.5 }) > 1000);
});
