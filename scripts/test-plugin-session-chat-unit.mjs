// bridge-plugin-session-chat.js 直测：降级短路 / 正常建会话收正文 / 两次失败收口。
import assert from 'node:assert/strict';
import { createPluginSessionChat } from '../src/bridge-plugin-session-chat.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function mk(over = {}) {
  const sessions = new Map();
  const waiters = new Map();
  const api = over.api ?? {
    sessions: {
      create: async () => ({ sessionId: 'sess-1' }),
      selectModel: async () => ({}),
      prompt: async ({ sessionId }) => {
        const w = waiters.get(sessionId);
        if (!w) throw new Error('无 waiter');
        w({ type: 'assistant/message', data: { time: Date.now(), message: { content: [{ type: 'text', text: '你好呀' }] } } });
        w({ type: 'turn/end' });
      },
    },
    events: { follow: () => {} },
  };
  const calls = { ok: 0, fail: 0, followed: [] };
  const deps = {
    pluginProxySessions: sessions,
    unwrap: (p) => p,
    log: () => {},
    pluginProxyWaiters: waiters,
    flattenPrompt: () => '【用户】嗨',
    pluginProxyHealthState: () => ({ demotedUntil: 0, fails: 0 }),
    pluginProxyWorkspace: async () => 'ws-1',
    pluginProxyMarkOk: () => { calls.ok += 1; },
    pluginProxyMarkFail: () => { calls.fail += 1; },
    api,
    cfg: { agentPreset: 'qq-chat' },
    ...over,
  };
  return { chat: createPluginSessionChat(deps), sessions, waiters, calls };
}

ok('健康标记降级中 → 直接返回原因，不建会话');
{
  const { chat } = mk({ pluginProxyHealthState: () => ({ demotedUntil: Date.now() + 600_000, fails: 3 }) });
  const r = await chat('qoder', 'm', { messages: [] });
  assert.match(r.why, /临时降级还剩/);
}

ok('正常路径：建内部会话 → 选中模型 → 等 turn/end 收正文');
{
  const { chat, sessions, waiters, calls } = mk();
  const r = await chat('qoder', 'model-a', { messages: [] });
  assert.equal(r.text, '你好呀');
  assert.equal(typeof r.ms, 'number');
  assert.equal(sessions.has('qoder'), true);
  assert.equal(sessions.get('qoder').model, 'model-a');
  assert.equal(waiters.size, 0, '结束后 waiter 必须清掉');
  assert.equal(calls.ok, 1);
}

ok('prompt 连续抛错 → 两次重试后返回原因并标 fail');
{
  const api = {
    sessions: {
      create: async () => ({ sessionId: 'sess-2' }),
      selectModel: async () => ({}),
      prompt: async () => { throw new Error('boom-upstream'); },
    },
    events: { follow: () => {} },
  };
  const { chat, calls } = mk({ api });
  const r = await chat('qoder', 'm', { messages: [] });
  assert.match(r.why, /boom-upstream/);
  assert.equal(calls.fail, 1);
}

// ── 2026-12-22：dumate 直连分支（6acf2d1 加的那 22 行）──────────────────────
// 这条分支原来一行覆盖都没有，覆盖率棘轮直接把 CI 打红。这里用注入的 dumateChat 驱动它：
// 成功 → 不建 DSH 会话、直接回正文并标 ok；失败 → 记一行日志后回落内部会话（行为不变）。
ok('dumate 直连成功 → 不建内部会话，直接回正文并标 ok');
{
  let calledWith = null;
  const { chat, sessions, calls } = mk({
    dumateDirectEnabled: () => true,
    dumateDirectChat: async (arg) => {
      calledWith = arg;
      return { ok: true, text: '搭子直连回的', ms: 42, account: 'acc-1' };
    },
  });
  const r = await chat('dumate', 'qwen38-flash', { messages: [{ role: 'user', content: '嗨' }], temperature: 0.3, max_tokens: 128 }, 90_000);
  assert.equal(r.text, '搭子直连回的');
  assert.equal(r.ms, 42);
  assert.equal(sessions.size, 0, '直连成功不该建 DSH 会话');
  assert.equal(calls.ok, 1, '标一次 ok');
  assert.equal(calledWith.model, 'qwen38-flash');
  assert.equal(calledWith.temperature, 0.3);
  assert.equal(calledWith.maxTokens, 128);
  assert.equal(calledWith.timeoutMs, 60_000, '超时按 60s 封顶（传进来的 90s 要压到 60s）');
}

ok('dumate 直连未成 → 回落内部会话（照样收正文）');
{
  const { chat, sessions } = mk({
    dumateDirectEnabled: () => true,
    dumateDirectChat: async () => ({ ok: false, code: 403, why: 'model_access_denied' }),
  });
  const r = await chat('dumate', 'qwen38-flash', { messages: [{ role: 'user', content: '嗨' }] });
  assert.equal(r.text, '你好呀', '回落走内部会话，拿到的是 mk 里那句中继正文');
  assert.equal(sessions.has('dumate'), true, '回落必须真的建了内部会话');
}

ok('dumate 开关关着 → 压根不调用直连，直接内部会话');
{
  let touched = 0;
  const { chat, sessions } = mk({
    dumateDirectEnabled: () => false,
    dumateDirectChat: async () => { touched += 1; return { ok: true, text: 'x', ms: 1 }; },
  });
  const r = await chat('dumate', 'qwen38-flash', { messages: [{ role: 'user', content: '嗨' }] });
  assert.equal(touched, 0, '开关关着不该碰直连');
  assert.equal(r.text, '你好呀');
  assert.equal(sessions.has('dumate'), true);
}

console.log(`\n${n} 条全绿`);