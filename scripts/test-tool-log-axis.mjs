#!/usr/bin/env node
// 工具流水轮次坐标（turn/step）回归（2026-11-12）
//
// 为什么单独立这个用例：
//   老大问「这一轮 6 步到底调了什么」，而 tool-calls.jsonl 原先只有
//   time/key/tool —— 事后只能靠时间戳猜，11/04 那轮 208 万 token 的构成
//   就是这么断掉的。给流水补 turn/step 是**观测改造**，它本身没有 UI，
//   一旦被后续重构悄悄绕过（改名、挪位置、少一个自增），现场不会有任何报错，
//   只是「又能猜了」。所以这里从 src/bridge.js 里**精确切取**真实代码在沙箱
//   里跑，锚点漂移立即 fail，而不是复写一份逻辑自己测自己。
//
// 覆盖：
//   1. turn/start 推进轮次、step 归零、callId 轴清空
//   2. DSH 重连重放同一个 turn/start 不会重复自增（这是最容易踩的坑）
//   3. 同一轮内 3 次 tool/call → step 1/2/3
//   4. 新 turn 后 step 重新从 1 开始、turn 递增
//   5. result 能靠 callId 对回同一步
//   6. callId 轴有上限，不会无限涨（防内存泄漏）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecordToolCallAxis } from '../src/bridge-record-tool-call-axis.js';

// eslint-disable-next-line no-unused-vars
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

// ── 取实现（2026-12-20 改锚点）─────────────────────────────────────
// recordToolCallAxis 已整函数搬进 src/bridge-record-tool-call-axis.js 并改成
// createRecordToolCallAxis(deps) 工厂（bridge.js 里连引用行都没了）。
// 旧写法从 bridge.js 里切 `const toolTurnSeq = APP_STATE.tool.toolTurnSeq;` 与
// `function recordToolCallAxis(` —— 搬家后这两段不存在，用例按设计报「锚点漂移」。
// 现在直接调工厂：依赖显式注入，测的是同一份源码，不再依赖它在哪个文件里。
const deps = {
  toolTurnSeq: new Map(),
  toolTurnKey: new Map(),
  toolTurnStep: new Map(),
  toolTurnRepeat: new Map(),
  toolCallAxis: new Map(),
};
const record = createRecordToolCallAxis(deps);
assert.equal(typeof record, 'function', 'createRecordToolCallAxis 没能返回 recordToolCallAxis');

// 模拟 turn/start 的推进逻辑。这段仍从源码切取，避免"测试里自己写一份"。
// 2026-12-20：搬到了 src/bridge-stage-01b.js，且改用 scope.* 前缀；
// 切片范围与替换规则跟着改，只影响取文本方式，不改产品文件。
const STAGE = fs.readFileSync(path.join(ROOT, 'src', 'bridge-stage-01b.js'), 'utf8').replace(/\r\n/g, '\n');
const tsStart = STAGE.indexOf('const tsTurnKey = frame.event.data?.turnId');
const tsEnd = STAGE.indexOf('}', STAGE.indexOf('scope.toolCallAxis.delete(frame.sessionId);', tsStart));
assert.ok(tsStart > 0 && tsEnd > tsStart, '锚点漂移：找不到 turn/start 的轮次推进代码');
const tsSrc = STAGE.slice(tsStart, tsEnd + 1)
  .replace(/frame\.event\.data/g, 'frameData')
  .replace(/frame\.sessionId/g, 'sessionId');
const advanceSrc = new Function('scope', 'frameData', 'sessionId', tsSrc);
const scope = {
  ...deps,
  sendToolSucceededSessions: new Set(),
  pendingSendToolCalls: new Set(),
  turnToolIntentNames: new Set(),
  pendingIntentToolCalls: new Set(),
  v2TurnStartAt: new Map(),
  turnLeaseNoted: new Set(),
};
const advance = (sessionId, frameData) => advanceSrc(scope, frameData, sessionId);

const SID = 'session-test';
check('第一轮 tool/start 后 turn=1、step=1', () => {
  advance(SID, { turnId: 't1' });
  assert.deepEqual({ ...record(SID, 'c1') }, { turn: 1, step: 1 });
});
check('同一轮内第 2、3 次调用 step 递增', () => {
  assert.equal(record(SID, 'c2').step, 2);
  assert.equal(record(SID, 'c3').step, 3);
});
check('DSH 重连重放同一个 turn/start 不重复自增（最关键的一条）', () => {
  advance(SID, { turnId: 't1' });
  advance(SID, { turnId: 't1' });
  const a = record(SID, 'c4');
  assert.equal(a.turn, 1, '重放后轮次号不该变');
  assert.equal(a.step, 4, 'step 必须接着上一轮数，不能被重放归零');
});
check('新 turn：轮次递增、step 重新从 1 开始', () => {
  advance(SID, { turnId: 't2' });
  const a = record(SID, 'c5');
  assert.equal(a.turn, 2);
  assert.equal(a.step, 1);
});
check('没有 turnId 时退回时间戳去重：不同次调用应各自推进', () => {
  const sid2 = 'session-no-turnid';
  advance(sid2, {});
  const a = record(sid2, 'x1');
  // 同一毫秒内可能相同，这里只断言拿到合法坐标，不锁具体轮次
  assert.ok(a.turn >= 1 && a.step === 1, `实际 turn=${a.turn} step=${a.step}`);
});
check('result 能靠 callId 对回同一步', () => {
  const sid3 = 'session-axis';
  advance(sid3, { turnId: 'a1' });
  const c1 = record(sid3, 'k1');
  const c2 = record(sid3, 'k2');
  const axisMap = deps.toolCallAxis.get(sid3);
  assert.deepEqual({ ...axisMap.get('k1') }, { ...c1 });
  assert.deepEqual({ ...axisMap.get('k2') }, { ...c2 });
});
check('callId 轴有上限（防内存泄漏）', () => {
  const sid4 = 'session-leak';
  advance(sid4, { turnId: 'b1' });
  for (let i = 0; i < 260; i++) record(sid4, `big-${i}`);
  const axisMap = deps.toolCallAxis.get(sid4);
  assert.ok(axisMap.size <= 200, `实际 ${axisMap.size} 条，应 ≤200`);
  // 最近的一条必须还在
  assert.ok(axisMap.has('big-259'), '淘汰策略必须保留最新，不能把刚发生的删掉');
});
check('新 turn 会清空上一轮的 callId 轴（避免串轮）', () => {
  const sid5 = 'session-clear';
  advance(sid5, { turnId: 'z1' });
  record(sid5, 'zz');
  advance(sid5, { turnId: 'z2' });
  const axisMap = deps.toolCallAxis.get(sid5);
  assert.equal(axisMap, undefined, '新轮开始时该会话的轴应被整体清掉');
});

console.log(`\n工具流水轮次坐标：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
