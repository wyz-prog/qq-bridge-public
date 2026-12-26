// 共享闸门单测（2026-12-14）：src/social-send-gate.js 的四个函数各走一遍通过/拒绝路径。
// 之所以单独一份：module-gate 的 R3 要求新模块必须有测试锚点，而且这四个函数是所有外发端点的
// 第一道门——只在各模块的集成测试里顺带过一遍，改坏时定位会很慢。
import assert from 'node:assert/strict';
import {
  requireSendTarget,
  headerTokenGate,
  requireBodyTokenSend,
  readSendTargetBody,
} from '../src/social/social-send-gate.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

function mk(over = {}) {
  const calls = { send: [] };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    getCfg: () => over.cfg ?? {},
    getCurrentMode: () => over.mode ?? 'reserved2',
    modeAllowed: () => over.modeAllowed !== false,
    tokenCanSendTo: (k, t) => t === 'good' && over.badToken !== true,
    agentTokenOk: (k, t) => t === 'agent-good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    groupBudgetSendError: () => (over.budget ? '群额度用完了' : null),
  };
  return { d, calls, last: () => calls.send[calls.send.length - 1] };
}

// ── requireSendTarget ─────────────────────────
await ok('requireSendTarget：合法 key 返回 kind/id', async () => {
  const { d, calls } = mk();
  assert.deepEqual(requireSendTarget(d, 'group:100'), { kind: 'group', id: 100 });
  assert.deepEqual(requireSendTarget(d, 'private:5'), { kind: 'private', id: 5 });
  assert.equal(calls.send.length, 0, '合法时不该回响应');
});

await ok('requireSendTarget：key 格式错 → 400 且返回 null', async () => {
  const { d, last } = mk();
  assert.equal(requireSendTarget(d, 'group-100'), null);
  assert.equal(last().status, 400);
  assert.match(last().body.error, /key 格式/);
});

await ok('requireSendTarget：id=0 / 非数字 → 403', async () => {
  const a = mk();
  assert.equal(requireSendTarget(a.d, 'group:0'), null);
  assert.equal(a.last().status, 403);
  const b = mk();
  assert.equal(requireSendTarget(b.d, 'private:000'), null, 'id 解析成 0 也要拦');
  assert.equal(b.last().status, 403);
});

await ok('requireSendTarget：白名单不放行 → 403', async () => {
  const { d, last } = mk({ modeAllowed: false });
  assert.equal(requireSendTarget(d, 'group:100'), null);
  assert.equal(last().status, 403);
  assert.match(last().body.error, /不在当前模式允许范围/);
});

// ── headerTokenGate ───────────────────────────
await ok('headerTokenGate：没带 header 整体跳过（老通道）', async () => {
  const { d, calls } = mk();
  assert.equal(headerTokenGate(d, { headers: {} }, 'group:100', { tool: 'x', label: 'qq_x' }), true);
  assert.equal(calls.send.length, 0);
});

await ok('headerTokenGate：token 无效 → 403', async () => {
  const { d, last } = mk({ badToken: true });
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'good' } }, 'group:100', { tool: 'x', label: 'qq_x' }), false);
  assert.equal(last().status, 403);
  assert.match(last().body.error, /token 无效/);
});

await ok('headerTokenGate：会话不允许 → 403', async () => {
  const { d, last } = mk({ sessionAllowed: false });
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'good' } }, 'group:100', { tool: 'x', label: 'qq_x' }), false);
  assert.match(last().body.error, /不在当前模式允许范围/);
});

await ok('headerTokenGate：工具未启用 → 403 且带工具名', async () => {
  const { d, last } = mk({ tools: { sendImage: false } });
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'good' } }, 'group:100', { tool: 'sendImage', label: 'qq_send_image' }), false);
  assert.equal(last().status, 403);
  assert.match(last().body.error, /qq_send_image/);
});

await ok('headerTokenGate：check=agentTokenOk 走通用 token 而不是会话 token', async () => {
  const { d } = mk();
  // 'good' 能过 tokenCanSendTo 但过不了 agentTokenOk
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'good' } }, 'group:100', { tool: 'study', label: 'qq_study', check: 'agentTokenOk' }), false);
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'agent-good' } }, 'group:100', { tool: 'study', label: 'qq_study', check: 'agentTokenOk' }), true);
});

await ok('headerTokenGate：全通过 → true 且不回响应', async () => {
  const { d, calls } = mk();
  assert.equal(headerTokenGate(d, { headers: { 'x-agent-token': 'good' } }, 'group:100', { tool: 'x', label: 'qq_x' }), true);
  assert.equal(calls.send.length, 0);
});

// ── requireBodyTokenSend ──────────────────────
await ok('requireBodyTokenSend：缺 token → 403', async () => {
  const { d, last } = mk();
  assert.equal(requireBodyTokenSend(d, 'group:100', '', { tool: 'sendVoice', label: 'qq_send_voice' }), false);
  assert.equal(last().status, 403);
  assert.match(last().body.error, /必须携带 agent token/);
});

await ok('requireBodyTokenSend：token 无效 → 403', async () => {
  const { d, last } = mk({ badToken: true });
  assert.equal(requireBodyTokenSend(d, 'group:100', 'good', { tool: 'sendVoice', label: 'qq_send_voice' }), false);
  assert.match(last().body.error, /token 无效/);
});

await ok('requireBodyTokenSend：工具未启用 → 403', async () => {
  const { d, last } = mk({ tools: { sendFile: false } });
  assert.equal(requireBodyTokenSend(d, 'group:100', 'good', { tool: 'sendFile', label: 'qq_send_file' }), false);
  assert.match(last().body.error, /qq_send_file/);
});

await ok('requireBodyTokenSend：会话不允许 → 403（顺序在工具之后）', async () => {
  const { d, last } = mk({ sessionAllowed: false });
  assert.equal(requireBodyTokenSend(d, 'group:100', 'good', { tool: 'sendVoice', label: 'qq_send_voice' }), false);
  assert.match(last().body.error, /不在当前模式允许范围/);
});

await ok('requireBodyTokenSend：全通过 → true', async () => {
  const { d, calls } = mk();
  assert.equal(requireBodyTokenSend(d, 'group:100', 'good', { tool: 'sendVoice', label: 'qq_send_voice' }), true);
  assert.equal(calls.send.length, 0);
});

// ── readSendTargetBody ────────────────────────
await ok('readSendTargetBody：返回 trim 过的 key 和原 body', async () => {
  const { d } = mk({ body: { key: '  group:100  ', other: 1 } });
  const got = await readSendTargetBody(d);
  assert.equal(got.key, 'group:100');
  assert.equal(got.body.other, 1);
});

await ok('readSendTargetBody：没有 key 时返回空串（由调用方判 400，不在这里判）', async () => {
  const { d, calls } = mk({ body: {} });
  const got = await readSendTargetBody(d);
  assert.equal(got.key, '');
  assert.equal(calls.send.length, 0, '这里只管额度，不该替调用方回 400');
});

await ok('readSendTargetBody：群额度用完 → 403 且返回 null', async () => {
  const { d, last } = mk({ body: { key: 'group:100' }, budget: true });
  assert.equal(await readSendTargetBody(d), null);
  assert.equal(last().status, 403);
  assert.match(last().body.error, /额度/);
});

console.log(`\n${pass} 条通过`);