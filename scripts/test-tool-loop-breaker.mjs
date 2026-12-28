#!/usr/bin/env node
// 回合循环熔断回归（2026-12-21）：步数硬顶 + 同工具同参数两级拦截
//
// 现场根因（state/tool-calls.jsonl）：弱档在工具面掉线后反复 read_page 搜同一张
// 头像参考，走到 step 100、连续 30+ 次同工具同参数、约 17 分钟零出站，聊天回合
// 只有 60 分钟时间硬上限，没有步数封顶/重复熔断，空转直到进程被拖崩截断。
//
// 对照社区成熟方案（OpenRouter doom-loop 阶梯 observe@2/block@3/stop@6；OpenClaw
// 同工具同参第 3 次提示换思路、第 20 次 block；Focused ReAct window=3 全相同即停；
// LangChain/LangGraph 步数默认 15~25）：本机取两级——同动作第 3 次 steer 提示换思路，
// 第 6 次 stop 作废停回合；步数硬顶默认 20（config 可配，0=关）。
import assert from 'node:assert/strict';
import { createMuxHandleToolEvents } from '../src/mux/mux-handle-tool-events.js';
import { createRecordToolCallAxis } from '../src/bridge-record-tool-call-axis.js';

let pass = 0;
let fail = 0;
const cases = [];
const check = (name, fn) => cases.push([name, fn]);

function makeDeps(overCfg = {}, opts = {}) {
  const maps = {
    toolTurnSeq: new Map(),
    toolTurnStep: new Map(),
    toolCallAxis: new Map(),
    toolTurnRepeat: new Map(),
    toolCallNames: new Map(),
    pendingIntentToolCalls: new Map(),
    pendingSendToolCalls: new Map(),
    turnToolIntentNames: new Map(),
    tokenReissueAt: new Map(),
    toolNameReissueAt: new Map(),
    toolNameReissueCount: new Map(),
  };
  const record = createRecordToolCallAxis({
    toolTurnSeq: maps.toolTurnSeq,
    toolTurnStep: maps.toolTurnStep,
    toolCallAxis: maps.toolCallAxis,
  });
  const calls = { voided: [], broken: [], steers: [], logs: [] };
  const deps = {
    QQ_TOOL_RE: /qq_(\w+)/,
    appendToolLog() {},
    deliverPrompt: async (key, text) => calls.steers.push({ key, text }),
    isSendToolName: opts.isSend ? () => true : () => false,
    log: (m) => calls.logs.push(m),
    markTurnVoided: (sid, why) => calls.voided.push({ sid, why }),
    pendingIntentToolCalls: maps.pendingIntentToolCalls,
    pendingSendToolCalls: maps.pendingSendToolCalls,
    recordToolCallAxis: record,
    sanitizeToolArgs: (x) => x,
    sendToolSucceededSessions: new Set(),
    tokenReissueAt: maps.tokenReissueAt,
    toolCallAxis: maps.toolCallAxis,
    toolCallNames: maps.toolCallNames,
    toolNameReissueAt: maps.toolNameReissueAt,
    toolNameReissueCount: maps.toolNameReissueCount,
    toolTurnSeq: maps.toolTurnSeq,
    toolTurnRepeat: maps.toolTurnRepeat,
    forceBreakStuckTurn: (key, sid, why) => calls.broken.push({ key, sid, why }),
    cfg: { socialV2: { wake: { turnToolStepLimit: 20, repeatSteerAt: 3, repeatStopAt: 6, ...overCfg } } },
    turnToolIntentNames: maps.turnToolIntentNames,
  };
  deps.handle = createMuxHandleToolEvents(deps);
  return { deps, calls };
}

async function fire(deps, tool, args, callId, sid = 'session-t', key = 'private:k') {
  await deps.handle({ frame: { sessionId: sid, event: { type: 'tool/call', data: { name: tool, callId, arguments: args } } }, key });
}

check('1. 不同工具/不同参数连续调用：不熔断、不下发 steer', async () => {
  const { deps, calls } = makeDeps();
  for (let i = 0; i < 5; i++) await fire(deps, 'read_page', { query: `topic-${i}` }, `c${i}`);
  assert.equal(calls.broken.length, 0, '不该 stop');
  assert.equal(calls.voided.length, 0, '不该作废');
  assert.equal(calls.steers.length, 0, '不该 steer');
});

check('2. 步数超过硬顶 20 → stop（作废 + 停 DSH 侧工作）', async () => {
  const { deps, calls } = makeDeps();
  for (let i = 0; i < 21; i++) await fire(deps, 'read_page', { query: `q-${i}` }, `c${i}`);
  assert.equal(calls.broken.length, 1, '应触发 1 次 stop');
  assert.equal(calls.voided.length, 1, '应作废 1 回合');
  assert.match(calls.broken[0].why, /步数/);
});

check('3. 同工具同参数第 3 次 → 只 steer，不打断', async () => {
  const { deps, calls } = makeDeps();
  for (let i = 0; i < 3; i++) await fire(deps, 'read_page', { query: '鲸鱼娘' }, `c${i}`);
  assert.equal(calls.steers.length, 1, '第 3 次应 steer 一次');
  assert.equal(calls.broken.length, 0, '不该 stop');
  assert.equal(calls.voided.length, 0, '不该作废');
});

check('4. 同工具同参数第 6 次 → stop', async () => {
  const { deps, calls } = makeDeps();
  for (let i = 0; i < 6; i++) await fire(deps, 'read_page', { query: '鲸鱼娘' }, `c${i}`);
  assert.equal(calls.broken.length, 1, '第 6 次应 stop');
  assert.equal(calls.steers.length, 1, '第 3 次已 steer 过一次');
});

check('5. 同工具不同参数：重复链重置，不累计', async () => {
  const { deps, calls } = makeDeps();
  await fire(deps, 'read_page', { query: 'a' }, 'c1');
  await fire(deps, 'read_page', { query: 'a' }, 'c2');
  await fire(deps, 'read_page', { query: 'b' }, 'c3');
  await fire(deps, 'read_page', { query: 'b' }, 'c4');
  await fire(deps, 'read_page', { query: 'b' }, 'c5');
  assert.equal(calls.broken.length, 0, '换参数后不应到 stop');
  assert.equal(calls.steers.length, 1, 'b 链 3 次相同，第 3 次 steer');
});

check('6. 参数键顺序不同视为同一动作（稳定指纹）', async () => {
  const { deps, calls } = makeDeps();
  await fire(deps, 'read_page', { query: 'x', page: 1 }, 'c1');
  await fire(deps, 'read_page', { page: 1, query: 'x' }, 'c2');
  await fire(deps, 'read_page', { query: 'x', page: 1 }, 'c3');
  assert.equal(calls.steers.length, 1, '键序不同应算同一动作，第 3 次 steer');
});

check('7. 步数硬顶关掉（0）→ 不触发步数熔断', async () => {
  const { deps, calls } = makeDeps({ turnToolStepLimit: 0 });
  for (let i = 0; i < 25; i++) await fire(deps, 'read_page', { query: `q-${i}` }, `c${i}`);
  assert.equal(calls.broken.length, 0, '步数熔断应被关闭');
  assert.equal(calls.voided.length, 0);
});

check('8. 发送工具换标点/空格的复读：归一化后算同一链，第 6 次 stop', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  const variants = [
    '在画呢，别催', '在画呢 别催', '在画呢，别催！',
    '在画呢别催', '在画呢，别催', '在画呢 别催',
  ];
  for (let i = 0; i < variants.length; i++) await fire(deps, 'qq_say', { place: 'private:k', text: variants[i] }, `c${i}`);
  assert.equal(calls.broken.length, 1, '换标点/空格的复读到第 6 次应 stop');
  assert.equal(calls.voided.length, 1, '应作废 1 回合');
});

check('9. 发送工具实词变了：不算同一链，不累计、不 stop', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  const variants = ['今天吃了饭', '明天去散步', '晚上看电影'];
  for (let i = 0; i < variants.length; i++) await fire(deps, 'qq_say', { place: 'private:k', text: variants[i] }, `c${i}`);
  assert.equal(calls.broken.length, 0, '实词不同不该 stop');
  assert.equal(calls.steers.length, 0, '不该 steer');
});

check('10. messages 字符串数组：复读归一同一链，第 6 次 stop', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  const variants = [
    ['在画呢，别催'], ['在画呢 别催'], ['在画呢，别催！'],
    ['在画呢别催'], ['在画呢，别催'], ['在画呢 别催'],
  ];
  for (let i = 0; i < variants.length; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: variants[i] }, `c${i}`);
  assert.equal(calls.broken.length, 1, '字符串数组复读到第 6 次应 stop');
});

check('11. messages JSON 数组字符串：解析后归一同一链，第 6 次 stop', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  const variants = [
    '["在画呢，别催"]', '["在画呢 别催"]', '["在画呢，别催！"]',
    '["在画呢别催"]', '["在画呢，别催"]', '["在画呢 别催"]',
  ];
  for (let i = 0; i < variants.length; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: variants[i] }, `c${i}`);
  assert.equal(calls.broken.length, 1, 'JSON 数组字符串复读到第 6 次应 stop');
});

check('12. messages 数组实词变了：不累计、不 stop', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  const variants = [['今天吃了饭'], ['明天去散步'], ['晚上看电影']];
  for (let i = 0; i < variants.length; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: variants[i] }, `c${i}`);
  assert.equal(calls.broken.length, 0, '实词不同不该 stop');
  assert.equal(calls.steers.length, 0, '不该 steer');
});

check('13. 两段数组与拼接单段不并链：段间分隔保留，不互相误拦', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  for (let i = 0; i < 3; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: ['在画呢', '别催'] }, `c${i}`);
  for (let i = 3; i < 6; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: ['在画呢别催'] }, `c${i}`);
  assert.equal(calls.broken.length, 0, '两段与单段拼接指纹不同，不该并链到 stop');
});

check('14. 单段自带分隔符与两段数组不并链：段数进指纹，对称碰撞被消除', async () => {
  const { deps, calls } = makeDeps({}, { isSend: true });
  for (let i = 0; i < 3; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: ['在画呢', '别催'] }, `c${i}`);
  for (let i = 3; i < 6; i++) await fire(deps, 'qq_send_message', { key: 'private:k', messages: ['在画呢|别催'] }, `c${i}`);
  assert.equal(calls.broken.length, 0, '两段与单段段数不同，指纹分开，不该并链到 stop');
});

for (const [name, fn] of cases) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
}
console.log(`\n回合循环熔断：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
