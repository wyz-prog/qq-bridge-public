#!/usr/bin/env node
// test-turn-marker-clear.mjs — DSH 重启后清「僵尸回合标记」的回归。
// 按本区惯例：从 bridge.js 按行原样切函数段，用 new Function 注入 stub，
// 跑的是线上同一份实现，不手抄一遍。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// __SEG_SRC__：整段搬出后，切段边界可能落在别的 src 文件里，按顺序拼接扫描
const SRC = ['bridge-islands-peel-1.js', 'bridge-dsh-resync.js', 'mux/mux-handle-turn-end.js', 'bridge.js'].map((f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')).join(String.fromCharCode(10));
const LINES = SRC.split(/\r?\n/);

const START = 'export function clearAllTurnMarkers(';
const END = 'export function ';
const a = LINES.findIndex((l) => l.startsWith(START));
const b = LINES.findIndex((l, i) => i > a && l.startsWith(END));
assert.ok(a >= 0 && b > a, '找不到 clearAllTurnMarkers 切段边界：bridge.js 结构变了要同步改用例');
const SEG = LINES.slice(a, b).join('\n').replace(/^export /gm, '');

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

const factory = new Function(`${SEG}\nreturn clearAllTurnMarkers;`);
const clearAllTurnMarkers = factory();

/** 造一套真实的 Map，并按需预置僵尸数据。 */
function makeWorld({ sessions = {}, turnStarts = [], collectors = [], lastEvent = [], leaseNoted = [], hardNoted = [], wakeKeys = [], wakeSince = [] } = {}) {
  const v2TurnStartAt = new Map(turnStarts.map((s) => [s, Date.now() - 600000]));
  const collectorsMap = new Map(collectors.map((s) => [s, { fake: true }]));
  const turnLastEventAt = new Map(lastEvent.map((s) => [s, Date.now() - 30000]));
  const turnLeaseNoted = new Set(leaseNoted);
  const turnHardLimitNoted = new Map(hardNoted.map((s) => [s, Date.now()]));
  const pendingWakeKeys = new Set(wakeKeys);
  const pendingWakeSince = new Map(wakeSince.map((k) => [k, Date.now()]));
  const stopped = [];
  const stopSessionWork = (sid) => { stopped.push(sid); return Promise.resolve(); };
  return {
    args: { state: { sessions }, v2TurnStartAt, collectors: collectorsMap, turnLastEventAt, turnLeaseNoted, turnHardLimitNoted, pendingWakeKeys, pendingWakeSince, stopSessionWork },
    maps: { v2TurnStartAt, collectors: collectorsMap, turnLastEventAt, turnLeaseNoted, turnHardLimitNoted, pendingWakeKeys, pendingWakeSince },
    stopped,
  };
}

console.log('\n── 僵尸回合清理 ──');

check('两个僵尸会话 → 回合/事件/租约标记全清，DSH 侧停活被通知 2 次', () => {
  const w = makeWorld({
    sessions: { 'private:1': 'sid-1', 'group:2': 'sid-2' },
    turnStarts: ['sid-1', 'sid-2'], collectors: ['sid-1', 'sid-2'],
    lastEvent: ['sid-1', 'sid-2'], leaseNoted: ['sid-1'], hardNoted: ['sid-2'],
    wakeKeys: ['private:1', 'group:2'], wakeSince: ['private:1'],
  });
  clearAllTurnMarkers(w.args);
  for (const [name, m] of Object.entries(w.maps)) {
    assert.strictEqual(m.size, 0, `${name} 应被清空，实际剩 ${m.size}`);
  }
  assert.deepStrictEqual([...w.stopped].sort(), ['sid-1', 'sid-2']);
});

check('孤儿 sessionId（只在 map、不在 state.sessions）也一起清，且通知到', () => {
  const w = makeWorld({ sessions: { 'private:1': 'sid-1' }, turnStarts: ['sid-1', 'sid-orphan'], collectors: ['sid-orphan'] });
  clearAllTurnMarkers(w.args);
  assert.strictEqual(w.maps.v2TurnStartAt.size, 0);
  assert.strictEqual(w.maps.collectors.size, 0);
  assert.ok(w.stopped.includes('sid-orphan'), '孤儿 sid 也要通知停活');
});

check('没有会话、没有标记 → 不崩、不误调停活', () => {
  const w = makeWorld({});
  clearAllTurnMarkers(w.args);
  assert.strictEqual(w.maps.v2TurnStartAt.size, 0);
  assert.deepStrictEqual(w.stopped, []);
});

check('stopSessionWork 抛同步异常 / 返回 rejected → 被吞掉，不中断清理', () => {
  const w = makeWorld({ sessions: { 'private:1': 'sid-1' }, turnStarts: ['sid-1'] });
  let n = 0;
  w.args.stopSessionWork = () => { n += 1; if (n === 1) throw new Error('boom'); return Promise.reject(new Error('async boom')); };
  assert.doesNotThrow(() => clearAllTurnMarkers(w.args));
  assert.strictEqual(w.maps.v2TurnStartAt.size, 0, '即便停活抛错也要把标记清掉');
});

check('pendingWake 的 Set 与时间戳 Map 都被清（否则它们会让会话继续判忙）', () => {
  const w = makeWorld({ wakeKeys: ['private:1', 'group:2', 'private:3'], wakeSince: ['private:1', 'group:2'] });
  clearAllTurnMarkers(w.args);
  assert.strictEqual(w.maps.pendingWakeKeys.size, 0);
  assert.strictEqual(w.maps.pendingWakeSince.size, 0);
});

console.log('\n── 源码不变量（防止以后被改回/漏调）──');

check('resyncDshBaseUrl 检测到端口变化后确实调用 clearAllTurnMarkers，且在 return true 之前', () => {
  const i = SRC.indexOf('async function resyncDshBaseUrl');
  assert.ok(i > 0, '找不到 resyncDshBaseUrl');
  const tail = SRC.slice(i);
  const callAt = tail.indexOf('clearAllTurnMarkers({');
  const retAt = tail.indexOf('return true;');
  assert.ok(callAt > 0, '端口变化后必须调用 clearAllTurnMarkers');
  assert.ok(retAt > 0 && callAt < retAt, '清理必须发生在 return true 之前');
});

check('清理受 v2TurnStartAt.size > 0 守卫，避免启动时白清一遍', () => {
  const i = SRC.indexOf('async function resyncDshBaseUrl');
  const tail = SRC.slice(i);
  const guard = tail.indexOf('if (v2TurnStartAt.size > 0)');
  const callAt = tail.indexOf('clearAllTurnMarkers({');
  assert.ok(guard > 0 && guard < callAt, '清理必须被 v2TurnStartAt.size > 0 守卫');
});

console.log(fail === 0 ? `\n✅ 僵尸回合清理回归通过（${pass} 项）` : `\n❌ ${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
