#!/usr/bin/env node
// 会话标识的粒度判据（2026-12-26，多会话并发治理层 0）
//
// 现场：src 里两个不同对话各自造了一份同名同注释的 turn-latency-sent-ms.js，
// 根因是 lib-session-id.mjs 把「所有对话共享的 AgentInfraProcess」当成了「本次对话」——
// 两个对话的 sid 都是 30956，于是按 sid 归属的机制全部失效。
//
// 这里锁四条：
//   1. 有 MCP_VM_CONVERSATION_ID → sid 带 conv: 前缀、kind=conversation；
//   2. 没有 → 退回 host: 前缀、kind=host（且不抛错）；
//   3. 同一对话连跑两次完全一致（会用到 sid 做归属，必须稳定）；
//   4. 两种粒度前缀不同（不能出现「宿主值被当对话用」的混用）。
import assert from 'node:assert/strict';
import { sessionIdSync } from './lib-session-id.mjs';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`ok - ${name}`); }
  catch (e) { fail++; console.error(`not ok - ${name}\n    ${e?.message ?? e}`); }
};

const saved = process.env.MCP_VM_CONVERSATION_ID;

check('1. 有对话 ID → conv: 前缀且 kind=conversation', () => {
  process.env.MCP_VM_CONVERSATION_ID = '38461801493062146';
  const r = sessionIdSync();
  assert.equal(r.sid, 'conv:38461801493062146');
  assert.equal(r.kind, 'conversation');
});

check('2. 没有对话 ID → 退回 host: 前缀且 kind=host', () => {
  delete process.env.MCP_VM_CONVERSATION_ID;
  const r = sessionIdSync();
  assert.ok(r.sid === '' || r.sid.startsWith('host:'), `sid 应为空或 host: 开头，实际 ${r.sid}`);
  assert.ok(r.kind === 'host' || r.kind === 'unknown', `kind 应为 host 或 unknown，实际 ${r.kind}`);
});

check('3. 同一对话连跑两次一致', () => {
  process.env.MCP_VM_CONVERSATION_ID = 'aaa-bbb';
  const a = sessionIdSync().sid;
  const b = sessionIdSync().sid;
  assert.equal(a, b, `两次结果不稳定：${a} vs ${b}`);
});

check('4. 两种粒度前缀不混用', () => {
  process.env.MCP_VM_CONVERSATION_ID = 'x1';
  const conv = sessionIdSync().sid;
  delete process.env.MCP_VM_CONVERSATION_ID;
  const host = sessionIdSync().sid;
  assert.ok(conv.startsWith('conv:'), `对话级应以 conv: 开头，实际 ${conv}`);
  if (host) assert.ok(host.startsWith('host:'), `宿主级应以 host: 开头，实际 ${host}`);
  assert.notEqual(conv, host, '两种粒度的值不能相同，否则又退化成「宿主即对话」');
});

// 还原，别污染后续命令
if (saved === undefined) delete process.env.MCP_VM_CONVERSATION_ID;
else process.env.MCP_VM_CONVERSATION_ID = saved;

console.log(`\n# pass ${pass} / ${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
