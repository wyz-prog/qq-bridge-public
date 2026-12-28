// normalizeProviderId 直测：投影名 → 宿主旧名归一；其余 provider 原样返回。
// 另覆盖借会话档（pluginSessionChat）入口归一：会话键 / selectModel 都用归一后的旧名。
import assert from 'node:assert/strict';
import { normalizeProviderId } from '../src/bridge-pure-utils-misc.js';
import { createPluginSessionChat } from '../src/bridge-plugin-session-chat.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

ok('投影名 qqbridge-qoder → 旧名 qoder');
assert.equal(normalizeProviderId('qqbridge-qoder'), 'qoder');

ok('投影名 qqbridge-lingxi → 旧名 wps-lingxi');
assert.equal(normalizeProviderId('qqbridge-lingxi'), 'wps-lingxi');

ok('宿主旧名原样返回，不误伤');
for (const p of ['qoder', 'wps-lingxi', 'raccoon', 'teleagent', 'dumate', 'loomy-direct', 'modelscope']) {
  assert.equal(normalizeProviderId(p), p);
}

ok('空值 / 空白归一为空串，不抛错');
assert.equal(normalizeProviderId(''), '');
assert.equal(normalizeProviderId('   '), '');
assert.equal(normalizeProviderId(null), '');
assert.equal(normalizeProviderId(undefined), '');

ok('前后空白被 trim 后再映射');
assert.equal(normalizeProviderId('  qqbridge-qoder  '), 'qoder');

// ── 借会话档入口归一：传投影名，会话键与 selectModel 必须落到旧名 ──────────────
function mk(over = {}) {
  const sessions = new Map();
  const waiters = new Map();
  const selectModelCalls = [];
  const api = over.api ?? {
    sessions: {
      create: async () => ({ sessionId: 'sess-1' }),
      selectModel: async (arg) => { selectModelCalls.push(arg); return {}; },
      prompt: async ({ sessionId }) => {
        const w = waiters.get(sessionId);
        if (!w) throw new Error('无 waiter');
        w({ type: 'assistant/message', data: { time: Date.now(), message: { content: [{ type: 'text', text: '你好呀' }] } } });
        w({ type: 'turn/end' });
      },
    },
    events: { follow: () => {} },
  };
  const deps = {
    pluginProxySessions: sessions,
    unwrap: (p) => p,
    log: () => {},
    pluginProxyWaiters: waiters,
    flattenPrompt: () => '【用户】嗨',
    pluginProxyHealthState: () => ({ demotedUntil: 0, fails: 0 }),
    pluginProxyWorkspace: async () => 'ws-1',
    pluginProxyMarkOk: () => {},
    pluginProxyMarkFail: () => {},
    api,
    cfg: { agentPreset: 'qq-chat' },
    ...over,
  };
  return { chat: createPluginSessionChat(deps), sessions, waiters, selectModelCalls };
}

ok('借会话传投影名 qqbridge-qoder → 会话键归一为 qoder，selectModel 带旧名');
{
  const { chat, sessions, selectModelCalls } = mk();
  const r = await chat('qqbridge-qoder', 'model-a', { messages: [] });
  assert.equal(r.text, '你好呀');
  assert.equal(sessions.has('qoder'), true, '会话键必须是归一后的旧名');
  assert.equal(sessions.has('qqbridge-qoder'), false, '不得残留投影名键');
  assert.equal(selectModelCalls[0].provider, 'qoder', 'selectModel 必须用宿主认的旧名');
}

ok('借会话传投影名 qqbridge-lingxi → 归一为 wps-lingxi');
{
  const { chat, sessions, selectModelCalls } = mk();
  const r = await chat('qqbridge-lingxi', 'lingxi-model', { messages: [] });
  assert.equal(r.text, '你好呀');
  assert.equal(sessions.has('wps-lingxi'), true);
  assert.equal(selectModelCalls[0].provider, 'wps-lingxi');
}

console.log(`\n${n} 条全绿`);
