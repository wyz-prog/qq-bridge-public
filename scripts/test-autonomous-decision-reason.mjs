#!/usr/bin/env node
// test-autonomous-decision-reason.mjs — T6 决策原因展示判据（2026-12-05）
//
// 设计 1.4：时间线每条执行事件旁显示「它当时想的是：」+ reason；
//   reason 来自审计 DECIDE/EXECUTE 的 detail.reason，非现场编造；
//   措辞标「它的说法，非事实」；体验层可隐藏，审计层一条不少。
// T6 增量：① reason 走既有脱敏（T5 已统一口径，时间线此前是裸 clip）；
//   ② 每条原因带来源事件与审计 seq，可点回源；
//   ③ 前端开关控制原因显示（默认开、localStorage 持久），隐藏只过滤文案不删事件行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildTimeline, buildDecisionReasons, buildView, writeView } from '../src/autonomous/autonomous-view-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-view-lib.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');

let pass = 0, fail = 0;
const test = (name, fn) => {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.error('  ✗ ' + name + '：' + e.message); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 't6-reason-'));
const row = (seq, event, reason, extra = {}) => ({
  seq, ts: '2026-12-05T10:00:00.000Z', event, module: event.toLowerCase(),
  detail: { reason, ...extra }
});

// —— 源码形状：数据层 ——
test('T6① buildTimeline 的 reason 走既有脱敏（不再裸 clip）', () => {
  const start = LIB.indexOf('export function buildTimeline');
  const body = LIB.slice(start, LIB.indexOf('\n}', start));
  assert.match(body, /reason:[\s\S]{0,80}safeViewText\(/, 'reason 必须走 safeViewText');
});

test('T6② 时间线原因带来源事件标记 reasonSource', () => {
  const start = LIB.indexOf('export function buildTimeline');
  const body = LIB.slice(start, LIB.indexOf('\n}', start));
  assert.match(body, /reasonSource:/);
});

test('T6③ 时间线原因带审计 seq（reasonSeq）可点回源', () => {
  const start = LIB.indexOf('export function buildTimeline');
  const body = LIB.slice(start, LIB.indexOf('\n}', start));
  assert.match(body, /reasonSeq:/);
});

test('T6④ buildDecisionReasons 的 reason 也走脱敏', () => {
  const start = LIB.indexOf('export function buildDecisionReasons');
  const body = LIB.slice(start, LIB.indexOf('\n}', start));
  assert.match(body, /safeViewText\(/);
});

test('T6⑤ 「它的说法非事实」标记 reasonIsClaim / isClaim 仍在', () => {
  assert.match(LIB, /reasonIsClaim:/);
  assert.match(LIB, /isClaim:\s*true/);
});

// —— 行为：脱敏 / 来源 / 有界 / 容错 ——
test('T6⑥ 时间线 reason 脱敏：本地路径不原样出现', () => {
  const p = '/home/user\\private\\note.md';
  const tl = buildTimeline([row(1, 'EXECUTE', `写文件 ${p}`)]);
  assert.ok(!tl[0].reason.includes(p), `原因泄漏原路径: ${tl[0].reason}`);
  assert.notEqual(tl[0].reason.replace(/\s/g, ''), '', '脱敏后仍可读');
});

test('T6⑦ reasonSource 等于审计事件类型', () => {
  const tl = buildTimeline([row(2, 'DECIDE', '空闲做小事'), row(3, 'EXECUTE', '已执行')]);
  const sources = tl.map((x) => x.reasonSource).sort();
  assert.deepEqual(sources, ['DECIDE', 'EXECUTE']);
});

test('T6⑧ reasonSeq 对应审计行 seq（点回源）', () => {
  const tl = buildTimeline([row(42, 'EXECUTE', '做点事')]);
  assert.equal(tl[0].reasonSeq, 42);
});

test('T6⑨ 无 reason 的事件不带来源/序号，不编造', () => {
  // 2026-12-11 起 REST 默认不进时间线（投影过滤，审计链不变），这里显式 showRest 才测得到。
  const tl = buildTimeline([row(9, 'REST', '')], { showRest: true });
  assert.equal(tl[0].reason, '');
  assert.equal(tl[0].reasonSource, null);
  assert.equal(tl[0].reasonSeq, null);
  assert.equal(tl[0].reasonIsClaim, false);
});

test('T6⑩ reasons 卡同样脱敏且保留 isClaim', () => {
  const p = '/srv/\qq-bridge\\secret\\x.md';
  const rs = buildDecisionReasons([row(11, 'DECIDE', `因为 ${p}`)]);
  assert.ok(!rs[0].reason.includes(p), `决策卡泄漏原路径: ${rs[0].reason}`);
  assert.equal(rs[0].isClaim, true);
  assert.equal(rs[0].seq, 11);
});

test('T6⑪ 超长 reason 有界（maxReasonChars）', () => {
  const long = '它当时想做一件很长的白名单内小事'.repeat(60);
  const tl = buildTimeline([row(1, 'EXECUTE', long)], { maxReasonChars: 40 });
  assert.ok(tl[0].reason.length <= 40, `长度 ${tl[0].reason.length} > 40`);
});

test('T6⑫ 坏行（_bad）被过滤，不影响好行', () => {
  const bad = { ...row(1, 'DECIDE', '坏行'), _bad: true };
  const tl = buildTimeline([bad, row(2, 'EXECUTE', '好行')]);
  assert.equal(tl.length, 1);
  assert.equal(tl[0].reasonSeq, 2);
});

test('T6⑬ buildView 仍输出 timeline + reasons，字段接通', () => {
  const d = tmp();
  try {
    const v = buildView(d, {});
    assert.ok(Array.isArray(v.timeline));
    assert.ok(Array.isArray(v.reasons));
    assert.ok(Array.isArray(v.weights));
    assert.ok(Array.isArray(v.memoryCards));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// —— 零写审计：体验层铁律 ——
test('T6⑭ writeView 只写 view/*，不碰 audit.jsonl', () => {
  const d = tmp();
  try {
    fs.mkdirSync(d, { recursive: true });
    const audit = path.join(d, 'audit.jsonl');
    fs.writeFileSync(audit, 'SENTINEL\n', 'utf8');
    const before = fs.readFileSync(audit, 'utf8');
    writeView(d, buildView(d, {}));
    assert.equal(fs.readFileSync(audit, 'utf8'), before, '审计链被改写');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// —— 前端：开关 + 措辞 + 不删行 ——
test('T6⑮ 前端有原因显示开关，默认开、localStorage 持久', () => {
  assert.match(HTML, /id="autoViewReasonToggle"/);
  assert.match(HTML, /qq-console-decision-reason/);
  assert.match(HTML, /reasonVisible\(\)/);
  assert.match(HTML, /autoViewReasonToggle"[^>]*checked|checked[^>]*autoViewReasonToggle/);
});

test('T6⑯ 开关只控制原因文案，时间线事件行本身保留', () => {
  assert.match(HTML, /reasonVisible\(\)[\s\S]{0,160}它当时想的是/);
  assert.match(HTML, /class="auto-tl-row/);
  assert.match(HTML, /它的说法，非事实/);
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
