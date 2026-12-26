// test-cov-runtime-bridge — runtime-event-bridge 的入口分支直测。
//
// 为什么单开一份：这个模块是「她此刻在哪」的唯一写者，CI 里行覆盖 35.35→35.03，
// 跌的不到一行。但没被走到的恰好是几条 fail-closed 边界：
// 审计动作白名单的 __proto__ 穿透、generation 传负数、dedupeKey 重复投递、
// 迟到的旧事件被栅栏拒、活动文本为空。这几条一旦放开，就会写出「她没做过的事」。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rtevt-'));
const stateFile = path.join(tmp, 'shared-runtime-state.json');

const B = await import('../src/runtime/runtime-event-bridge.mjs');

test('auditActionToText：白名单内给人话，未知/空/非字符串/__proto__ 一律空串', () => {
  assert.equal(B.auditActionToText('screenshot'), '截了一张屏');
  assert.equal(B.auditActionToText('rm -rf /'), '');
  assert.equal(B.auditActionToText(''), '');
  assert.equal(B.auditActionToText(null), '');
  assert.equal(B.auditActionToText('__proto__'), '', '原型链不得穿透');
  assert.equal(B.auditActionToText('constructor'), '');
});

test('makeRuntimeEvent：at 非法回落 now、payload 非对象当空、source 截 40 字', () => {
  const ev = B.makeRuntimeEvent('venue-enter', { venue: 'qq', source: 'x'.repeat(80) }, 'abc');
  assert.equal(ev.type, 'venue-enter');
  assert.equal(ev.venue, 'qq');
  assert.equal(ev.source.length, 40);
  assert.ok(ev.at > 0);
  assert.match(ev.observed_at, /^\d{4}-\d{2}-\d{2}T/);
  const ev2 = B.makeRuntimeEvent('presence-change', '不是对象');
  assert.equal(ev2.source, 'local');
  const ev3 = B.makeRuntimeEvent('', null, Date.now());
  assert.equal(ev3.type, '');
});

test('makeRuntimeEvent：generation 负数夹到 0、非数字忽略、dedupeKey 截 160', () => {
  const ev = B.makeRuntimeEvent('activity', { generation: -5, dedupeKey: 'k'.repeat(300) });
  assert.equal(ev.generation, 0);
  assert.equal(ev.dedupeKey.length, 160);
  const ev2 = B.makeRuntimeEvent('activity', { generation: 'abc' });
  assert.equal('generation' in ev2, false);
  const ev3 = B.makeRuntimeEvent('activity', { generation: 3.9 });
  assert.equal(ev3.generation, 3);
});

test('recordRuntimeEvent：正常写 state + 事件日志，返回 applied', () => {
  const r = B.recordRuntimeEvent(stateFile, B.makeRuntimeEvent('venue-enter', { venue: 'qq', dedupeKey: 'd1' }), Date.now());
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.reason, 'applied');
  assert.ok(fs.existsSync(stateFile));
  const evt = path.join(path.dirname(stateFile), 'runtime-events.jsonl');
  assert.ok(fs.existsSync(evt), '事件日志要跟着 state 落在同目录');
  const lines = fs.readFileSync(evt, 'utf8').trim().split('\n').filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.type, 'venue-enter');
  assert.equal(last.status, 'observed');
  assert.equal(last.writer, 'runtime-event-bridge');
  assert.equal(last.dedupeKey, 'stage1:d1');
});

test('recordRuntimeEvent：同 dedupeKey 再来一次算 duplicate，不涨代次', () => {
  const before = B.renderRuntimeLineFrom(stateFile);
  const r = B.recordRuntimeEvent(stateFile, B.makeRuntimeEvent('venue-enter', { venue: 'qq', dedupeKey: 'd1' }), Date.now());
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(r.reason, 'duplicate');
  assert.equal(B.renderRuntimeLineFrom(stateFile), before, '重复投递不能改状态');
});

test('recordRuntimeEvent：带 generation 且不高于当前代 → 判 stale（迟到事件不许复活旧状态）', () => {
  const file2 = path.join(tmp, 'fence.json');
  B.recordRuntimeEvent(file2, B.makeRuntimeEvent('venue-enter', { venue: 'qq' }), Date.now());
  // 栅栏判据是 generation <= 当前代；当前代从 0 起，所以显式给 0 也属于「迟到」
  const r = B.recordRuntimeEvent(file2, B.makeRuntimeEvent('venue-enter', { venue: 'home', generation: 0 }), Date.now());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stale');
  assert.equal(r.changed, false);
});

test('recordRuntimeEvent：写在不可能的位置只回 error:，不抛给调用方', () => {
  const r = B.recordRuntimeEvent(tmp, B.makeRuntimeEvent('venue-enter', { venue: 'qq' }), Date.now());
  assert.equal(r.ok, false);
  assert.match(r.reason, /^error:/);
  assert.equal(r.line, '');
});

test('noteActivity：空文本直接 empty，一个字都不写', () => {
  const r = B.noteActivity(stateFile, '   ');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty');
  assert.equal(r.generation, 0);
  const ok = B.noteActivity(stateFile, '在整理笔记');
  assert.equal(ok.ok, true);
  assert.equal(ok.changed, true);
});

test('noteVenue / notePresence：走 source 默认值与 reason 截断', () => {
  const v = B.noteVenue(stateFile, 'wechat');
  assert.equal(v.ok, true);
  const p = B.notePresence(stateFile, 'sleeping', 'r'.repeat(200));
  assert.equal(p.ok, true);
  assert.ok(p.line.length > 0);
});

test('cleanup', () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});