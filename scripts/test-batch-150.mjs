// 第 150 刀直测：pumpMux 的 tool/call + tool/result 两段（117 行）搬进 src/mux-handle-tool-events.js。
// 判据：
//  ① 模块导出工厂、注入键与主文件装配参数严格一致；
//  ② tool/call 帧：QQ 工具名要进 pendingIntentToolCalls，发送类工具要进 pendingSendToolCalls，名字要进 toolCallNames；
//  ③ tool/result 帧「unknown tool」：必须作废本回合（markTurnVoided），这是「工具面掉线」的兜底；
//  ④ 正常成功帧：要进 sendToolSucceededSessions，且不许误作废。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';
import { grabCallArgs } from './lib/split-shape.mjs';

const MODULE = 'src/mux/mux-handle-tool-events.js';
const FACTORY = 'createMuxHandleToolEvents';
const mod = fs.readFileSync(MODULE, 'utf8');
const bridge = bridgeSource();

assert.ok(mod.includes(`export function ${FACTORY}(deps)`), '必须导出工厂');
const declared = [...mod.matchAll(/^\s*const ([A-Za-z_$][\w$]*) = deps\.\1;/gm)].map((m) => m[1]);
// 第 170~173 刀后：装配调用搬到 stage 模块、键带 scope. 前缀，必须括号平衡抓参。
const calls = grabCallArgs(bridge, FACTORY).filter((c) => c.includes(':'));
assert.ok(calls.length > 0, '主文件必须有装配调用');
const passed = calls.join(',').split(',').map((s) => s.trim().replace(/^\{/, '').split(':')[0].trim()).filter(Boolean);
assert.deepEqual([...new Set(passed)].sort(), [...new Set(declared)].sort(), '注入键与模块声明必须一致');
assert.equal((bridge.match(new RegExp(`${FACTORY}\\{`, 'g')) || []).length, 0, '装配参数不许重复');
assert.ok(!/get[A-Z][\w$]*\(\)\s*=[^=]/.test(mod), '模块里不许有 getX() = … 右值赋值');

// 真实依赖（用真 Map，才能验证「有没有记账」）
const pendingIntentToolCalls = new Map();
const pendingSendToolCalls = new Map();
const toolCallNames = new Map();
const toolCallAxis = new Map();
const sendToolSucceededSessions = new Set();
const voided = [];
const delivered = [];
const deps = {
  QQ_TOOL_RE: /^mcp__snowluma__(.+)$/,
  appendToolLog: () => {},
  deliverPrompt: (k, text) => { delivered.push({ k, text }); return Promise.resolve(); },
  isSendToolName: (n) => /qq_(send_|reply|send_burst)/.test(n),
  log: () => {},
  markTurnVoided: (sid, why) => { voided.push({ sid, why }); },
  pendingIntentToolCalls,
  pendingSendToolCalls,
  recordToolCallAxis: () => ({ turn: 1, seq: 1 }),
  sanitizeToolArgs: (a) => a,
  sendToolSucceededSessions,
  tokenReissueAt: new Map(),
  toolCallAxis,
  toolCallNames,
  toolNameReissueAt: new Map(),
  toolNameReissueCount: new Map(),
  toolTurnSeq: new Map(),
  toolTurnRepeat: new Map(),
  forceBreakStuckTurn: () => {},
  cfg: {},
  turnToolIntentNames: new Map(),
};
assert.deepEqual(declared.filter((n) => !(n in deps)), [], '测试得覆盖全部注入键');
const handle = (await import(pathToFileURL(path.resolve(MODULE)).href))[FACTORY](deps);
assert.equal(typeof handle, 'function');

// ② tool/call：发送类 QQ 工具
await handle({
  frame: { sessionId: 's1', event: { type: 'tool/call', data: { name: 'mcp__snowluma__qq_send_msg', callId: 'c1', arguments: { a: 1 } } } },
  key: 'private:1',
});
assert.ok(pendingSendToolCalls.get('s1')?.has('c1'), '发送类工具必须记进 pendingSendToolCalls');
assert.equal(pendingIntentToolCalls.get('s1')?.get('c1'), 'qq_send_msg', 'QQ 工具必须记进 pendingIntentToolCalls');
assert.equal(toolCallNames.get('s1')?.get('c1'), 'mcp__snowluma__qq_send_msg', 'callId→工具名必须记进 toolCallNames');

// ③a tool/result「unknown tool + 名字类可自愈」→ 2026-12-26 起不作废，改补发裸名纠偏指引。
// （原因见模块注释：无条件作废会让自愈成功后的回合仍按作废收尾，导致 replyCheck 补唤醒、同一件事发两遍）
await handle({
  frame: {
    sessionId: 's1',
    event: { type: 'tool/result', data: { message: { isError: true, content: [{ text: 'unknown tool: qq_reply' }], source: { callId: 'c1' } } } },
  },
  key: 'private:1',
});
assert.equal(voided.length, 0, '名字类错误且可自愈时不许作废本回合');
assert.equal(delivered.length, 1, '应补发一次裸名纠偏指引');
assert.match(delivered[0].text, /qq_reply/, '纠偏指引要点名那个工具');
assert.ok(!sendToolSucceededSessions.has('s1'), '失败帧不许记成功');

// ③b 救不回来的（抠不出 qq_ 名字）→ 必须作废本回合，这是「工具面掉线」的兜底
await handle({
  frame: {
    sessionId: 's3',
    event: { type: 'tool/result', data: { message: { isError: true, content: [{ text: 'unknown tool: weird_tool' }], source: { callId: 'c7' } } } },
  },
  key: 'private:2',
});
assert.equal(voided.length, 1, '抠不出 qq_ 名字时必须作废本回合');
assert.equal(voided[0].sid, 's3');

// ④ 正常成功帧：先来一条 tool/call，才有 pending 可销账
await handle({
  frame: { sessionId: 's2', event: { type: 'tool/call', data: { name: 'mcp__snowluma__qq_send_msg', callId: 'c9', arguments: {} } } },
  key: 'private:1',
});
await handle({
  frame: {
    sessionId: 's2',
    event: { type: 'tool/result', data: { message: { isError: false, content: [{ text: 'ok' }], source: { callId: 'c9' } } } },
  },
  key: 'private:1',
});
assert.ok(sendToolSucceededSessions.has('s2'), '成功帧必须进 sendToolSucceededSessions');
assert.equal(voided.length, 1, '成功帧不许误作废');

console.log(`✓ 第 150 刀直测通过：${declared.length} 个注入键，tool/call 记账、unknown tool 作废、成功帧不误伤`);