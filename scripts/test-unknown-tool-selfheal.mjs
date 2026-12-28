#!/usr/bin/env node
// unknown tool 分流回归（2026-12-26）：能自愈的不许作废整轮
//
// 现场（state/bridge.log 12-26 20:16~20:36，私聊 private:<qq-id>）：
//   20:16:36 回合作废 · 原因=工具面掉线 Error: unknown tool "mcp__snowluma__qq_send_message"
//   20:16:48 工具统一发送：成功 1/1 条        ← 她按纠偏提示重试，其实发成功了
//   20:17:07 补确认已读至 seq3728（清 1 条）  ← seq3729 没推进
//   20:17:36 私聊 seq3729 仍在未读且没有对应回复 → 补唤醒
//   20:17:17 / 20:17:23 又把同一件事发了两遍
//
// 根因：旧实现在 L163 处**无条件先 markTurnVoided**，然后才进「名字类自愈」分支。
// 作废标记留着 → 回合计尾按作废处理 → 已发出的话不算「对那条未读的回复」→
// 下一轮补唤醒 → 同一件事说两遍。两遍叠进上下文还引发人称粘连
// （20:28:13 把「我去」写成「你去」）。
//
// 本文件锁住三条分流：
//   1. unknown tool + 抠得出 qq_ 名字 + 本回合没发过消息 + 冷却/配额都够 → 只纠偏，不作废；
//   2. unknown tool + 本回合已经发过消息（再投会重复发言）→ 作废；
//   3. 会话令牌无效 → 作废（本回合内容确实无效，要她用新令牌重来）。
import assert from 'node:assert/strict';
import { createMuxHandleToolEvents } from '../src/mux/mux-handle-tool-events.js';
import { createRecordToolCallAxis } from '../src/bridge-record-tool-call-axis.js';

let pass = 0;
let fail = 0;
const cases = [];
const check = (name, fn) => cases.push([name, fn]);

function makeDeps() {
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
    isSendToolName: () => false,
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
    cfg: { socialV2: { wake: { turnToolStepLimit: 20, repeatSteerAt: 3, repeatStopAt: 6 } } },
    turnToolIntentNames: maps.turnToolIntentNames,
  };
  deps.handle = createMuxHandleToolEvents(deps);
  return { deps, calls, maps };
}

// 造一个 tool/result 失败帧（形状与 DSH 事件流一致：message.content[0].text 是错误原文）
function resultFrame(sid, callId, errorText) {
  return {
    sessionId: sid,
    event: {
      type: 'tool/result',
      data: { message: { isError: true, content: [{ isError: true, text: errorText }], source: { callId } } },
    },
  };
}

async function fireCall(deps, sid, tool, callId) {
  await deps.handle({
    frame: { sessionId: sid, event: { type: 'tool/call', data: { name: tool, callId, arguments: {} } } },
    key: 'private:k',
  });
}

async function fireResult(deps, sid, callId, errorText) {
  await deps.handle({ frame: resultFrame(sid, callId, errorText), key: 'private:k' });
}

check('1. unknown tool 能自愈 → 不作废，只补一次纠偏', async () => {
  const { deps, calls } = makeDeps();
  const sid = 's-heal';
  await fireCall(deps, sid, 'mcp__snowluma__qq_send_message', 'c1');
  await fireResult(deps, sid, 'c1', 'unknown tool "mcp__snowluma__qq_send_message"');
  assert.equal(calls.voided.length, 0, '能自愈的必须不作废（这是 20:16 重复发的直接根因）');
  assert.equal(calls.steers.length, 1, '应补发一次裸名纠正提示');
  assert.match(calls.steers[0].text, /qq_send_message/, '纠偏里要带裸名');
  assert.doesNotMatch(calls.steers[0].text, /mcp__snowluma__qq_send_message/, '不能让她再用带前缀的名字');
});

check('2. unknown tool 但本回合已发过消息 → 作废（防重复发言）', async () => {
  const { deps, calls, maps } = makeDeps();
  const sid = 's-spoke';
  maps.turnToolIntentNames.set(sid, new Set(['qq_send_message']));
  await fireCall(deps, sid, 'mcp__snowluma__qq_send_message', 'c2');
  await fireResult(deps, sid, 'c2', 'unknown tool "mcp__snowluma__qq_send_message"');
  assert.equal(calls.voided.length, 1, '已发过消息再重投会重复，必须作废');
  assert.equal(calls.steers.length, 0, '不许再补纠偏');
});

check('3. 会话令牌无效 → 作废并补新令牌', async () => {
  const { deps, calls } = makeDeps();
  const sid = 's-token';
  await fireCall(deps, sid, 'qq_send_message', 'c3');
  await fireResult(deps, sid, 'c3', '会话令牌无效');
  assert.equal(calls.voided.length, 1, '令牌失效要作废本回合');
  assert.equal(calls.steers.length, 1, '应补发新令牌提示');
  assert.match(calls.steers[0].text, /令牌/);
});

check('4. 抠不出 qq_ 名字的工具面错误 → 仍然作废', async () => {
  const { deps, calls } = makeDeps();
  const sid = 's-nonname';
  await fireCall(deps, sid, 'read_page', 'c4');
  await fireResult(deps, sid, 'c4', 'unknown tool "read_page" not registered');
  assert.equal(calls.voided.length, 1, '非 qq_ 工具无法自愈，照旧作废');
  assert.equal(calls.steers.length, 0);
});

check('5. 自愈成功写重发时间戳；120s 冷却内同工具再错不再二次纠偏', async () => {
  const { deps, calls, maps } = makeDeps();
  const sid = 's-cooldown';
  await fireCall(deps, sid, 'mcp__snowluma__qq_send_message', 'c5a');
  await fireResult(deps, sid, 'c5a', 'unknown tool "mcp__snowluma__qq_send_message"');
  assert.equal(calls.steers.length, 1, '首次自愈补一次纠偏');
  assert.ok(maps.toolNameReissueAt.has('private:k'), '自愈后应写入重发时间戳（now 快照，键为会话 key）');
  assert.equal(maps.toolNameReissueCount.get('private:k')?.n, 1, '重发计数记 1');
  // 同帧紧接着再报同一个错：120s 冷却未到，canSelfHeal 为假，不再二次纠偏、改作废。
  await fireCall(deps, sid, 'mcp__snowluma__qq_send_message', 'c5b');
  await fireResult(deps, sid, 'c5b', 'unknown tool "mcp__snowluma__qq_send_message"');
  assert.equal(calls.steers.length, 1, '冷却内不许再补第二次纠偏');
  assert.equal(calls.voided.length, 1, '冷却内再错按作废处理');
});

for (const [name, fn] of cases) {
  try {
    await fn();
    pass++;
    console.log(`ok - ${name}`);
  } catch (error) {
    fail++;
    console.error(`not ok - ${name}\n    ${error?.message ?? error}`);
  }
}
console.log(`\n# pass ${pass} / ${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
