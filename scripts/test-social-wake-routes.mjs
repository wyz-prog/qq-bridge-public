// 会话运维三端点（states / thoughts / wake）的行为测试。
// 重点不在「有没有返回 200」，而在三处静默错：
//   ① firstUnreadAt 取错了起点 → wake-guard 永远认为「还在处理中」
//   ② 首轮唤醒没升成 bootstrap → 会话永远拿不到初始提示词
//   ③ currentMode / cfg 被当成快照传进来 → 切模式后仍按旧模式判准入
import assert from 'node:assert/strict';
import { createSocialWakeRoutes } from '../src/console-routes/console-routes-social-wake.js';

let pass = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

function mk(over = {}) {
  const calls = { send: [], save: 0, wake: [], logs: [], mode: 0 };
  const state = {};
  const d = {
    sendJson: (body, status) => calls.send.push({ body, status: status ?? 200 }),
    socialV2: { conversations: new Map() },
    getSocialV2State: (k) => state[k] ?? (state[k] = {}),
    harvestThoughtsFromMemoryV2: () => [{ text: '想她' }],
    emotionProactiveFactorV2: () => 0.5,
    getCurrentMode: () => {
      calls.mode += 1;
      return over.mode ?? 'reserved2';
    },
    getCfg: () => ({ tag: 'cfg' }),
    modeAllowed: () => true,
    saveSocialV2State: () => {
      calls.save += 1;
    },
    sendWakePromptV2: async (k, r) => {
      calls.wake.push([k, r]);
    },
    log: (...a) => calls.logs.push(a.join(' ')),
    readBody: async () => over.body ?? {},
    now: over.now ? () => over.now : undefined,
    ...over.deps,
  };
  return { routes: createSocialWakeRoutes(d), calls, state };
}

console.log('states');

await okAsync('两条会话都进列表，字段齐全', async () => {
  const conv = new Map();
  conv.set('group:1', { wakeConfig: { noActionCount: 2 }, unread: [{ time: 30 }, { time: 10 }], recentMessages: [1], lastIncomingAt: 99 });
  conv.set('private:2', { wakeConfig: {}, unread: [], recentMessages: [] });
  const r2 = mk({ deps: { socialV2: { conversations: conv } } });
  await r2.routes['/api/socialV2/states'].run();
  const out = r2.calls.send[0];
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.conversations.length, 2);
  assert.equal(out.body.conversations[0].noActionCount, 2);
  assert.equal(out.body.conversations[0].lastIncomingAt, 99);
});

await okAsync('firstUnreadAt 取最早到达的那条，不是最后一条', async () => {
  const conv = new Map([
    ['group:1', { wakeConfig: {}, unread: [{ time: 30 }, { time: 10 }, { time: 20 }], recentMessages: [] }],
  ]);
  const { routes, calls } = mk({ deps: { socialV2: { conversations: conv } } });
  await routes['/api/socialV2/states'].run();
  assert.equal(calls.send[0].body.conversations[0].firstUnreadAt, 10);
});

await okAsync('unread 里没有 time 的条目不算起点', async () => {
  const conv = new Map([['group:1', { wakeConfig: {}, unread: [{}, { time: '0' }, { time: 7 }], recentMessages: [] }]]);
  const { routes, calls } = mk({ deps: { socialV2: { conversations: conv } } });
  await routes['/api/socialV2/states'].run();
  assert.equal(calls.send[0].body.conversations[0].firstUnreadAt, 7);
});

await okAsync('noActionCount 缺失时回落 0', async () => {
  const conv = new Map([['group:1', { wakeConfig: {}, unread: [], recentMessages: [] }]]);
  const { routes, calls } = mk({ deps: { socialV2: { conversations: conv } } });
  await routes['/api/socialV2/states'].run();
  assert.equal(calls.send[0].body.conversations[0].noActionCount, 0);
});

console.log('thoughts');

await okAsync('空 key 直接 400', async () => {
  const { routes, calls } = mk();
  await routes['/api/socialV2/thoughts'].run({ url: new URL('http://x/api/socialV2/thoughts') });
  assert.equal(calls.send[0].status, 400);
  assert.match(calls.send[0].body.error, /key 不能为空/);
});

await okAsync('key 格式不对 400', async () => {
  const { routes, calls } = mk();
  await routes['/api/socialV2/thoughts'].run({ url: new URL('http://x/?key=abc') });
  assert.equal(calls.send[0].status, 400);
  assert.match(calls.send[0].body.error, /group:群号/);
});

await okAsync('过期心念被过滤，未过期的保留', async () => {
  const future = Date.now() + 60000;
  const past = Date.now() - 1000;
  const { routes, calls, state } = mk();
  state['group:1'] = { pendingThoughts: [{ text: 'a', expiresAt: future }, { text: 'b', expiresAt: past }, { text: 'c' }] };
  await routes['/api/socialV2/thoughts'].run({ url: new URL('http://x/?key=group:1') });
  const pending = calls.send[0].body.pending.map((t) => t.text);
  assert.deepEqual(pending, ['a', 'c']);
});

await okAsync('preview 与 emotion 原样透传', async () => {
  const { routes, calls } = mk();
  await routes['/api/socialV2/thoughts'].run({ url: new URL('http://x/?key=private:2') });
  assert.deepEqual(calls.send[0].body.preview, [{ text: '想她' }]);
  assert.equal(calls.send[0].body.emotion, 0.5);
});

await okAsync('正好到期的瞬间就算过期（严格小于才保留）', async () => {
  const { routes, calls, state } = mk({ now: 1000 });
  state['group:1'] = { pendingThoughts: [{ text: '恰好', expiresAt: 1000 }, { text: '晚一点', expiresAt: 1001 }, { text: '早一点', expiresAt: 999 }] };
  await routes['/api/socialV2/thoughts'].run({ url: new URL('http://x/?key=group:1') });
  assert.deepEqual(calls.send[0].body.pending.map((t) => t.text), ['晚一点']);
});

await okAsync('超大数字 key 视为非法目标（403），不会静默放行', async () => {
  const { routes, calls } = mk({ deps: { readBody: async () => ({ key: `group:${'9'.repeat(400)}` }) } });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 403);
  assert.match(calls.send[0].body.error, /不在当前模式允许范围内/);
});

console.log('wake');

await okAsync('空 key 400', async () => {
  const { routes, calls } = mk();
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 400);
});

await okAsync('非 reserved2 模式 403，提示里带当前模式', async () => {
  const { routes, calls } = mk({ mode: 'closed-agent', deps: { readBody: async () => ({ key: 'group:9' }) } });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 403);
  assert.match(calls.send[0].body.error, /closed-agent/);
});

await okAsync('key 格式不对 400', async () => {
  const { routes, calls } = mk({ deps: { readBody: async () => ({ key: 'oops' }) } });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 400);
});

await okAsync('模式准入不放行 403', async () => {
  const { routes, calls } = mk({ deps: { readBody: async () => ({ key: 'group:9' }), modeAllowed: () => false } });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 403);
  assert.match(calls.send[0].body.error, /不在当前模式允许范围内/);
});

await okAsync('首轮唤醒升级成 bootstrap，并落盘', async () => {
  const { routes, calls, state } = mk({ deps: { readBody: async () => ({ key: 'group:9', reason: 'admin' }) } });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(state['group:9'].bootstrapSent, true);
  assert.equal(calls.save, 1);
  assert.deepEqual(calls.wake[0], ['group:9', 'bootstrap']);
  assert.equal(calls.send[0].body.firstWake, true);
  assert.equal(calls.send[0].body.requestedReason, 'admin');
});

await okAsync('非首轮沿用请求里的 reason', async () => {
  const { routes, calls, state } = mk({ deps: { readBody: async () => ({ key: 'group:9', reason: 'ping' }) } });
  state['group:9'] = { bootstrapSent: true };
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.deepEqual(calls.wake[0], ['group:9', 'ping']);
  assert.equal(calls.send[0].body.firstWake, false);
});

await okAsync('reason 缺省回落 admin', async () => {
  const { routes, calls, state } = mk({ deps: { readBody: async () => ({ key: 'group:9' }) } });
  state['group:9'] = { bootstrapSent: true };
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.deepEqual(calls.wake[0], ['group:9', 'admin']);
});

await okAsync('唤醒失败不抛、记日志、HTTP 仍回 ok', async () => {
  const { routes, calls, state } = mk({
    deps: {
      readBody: async () => ({ key: 'group:9' }),
      sendWakePromptV2: async () => {
        throw new Error('boom');
      },
    },
  });
  state['group:9'] = { bootstrapSent: true };
  await routes['/api/socialV2/wake'].run({ req: {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.send[0].body.ok, true);
  assert.ok(calls.logs.some((l) => l.includes('boom')));
});

await okAsync('每次判准入都重新取 currentMode（不是快照）', async () => {
  let mode = 'closed-agent';
  const { routes, calls } = mk({
    deps: {
      readBody: async () => ({ key: 'group:9' }),
      getCurrentMode: () => mode,
    },
  });
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].status, 403);
  mode = 'reserved2';
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[1].body.ok, true);
});

await okAsync('旧唤醒定时器被清掉', async () => {
  const timer = setTimeout(() => {}, 10000);
  const { routes, state } = mk({ deps: { readBody: async () => ({ key: 'group:9' }) } });
  state['group:9'] = { bootstrapSent: true, pendingWakeTimer: timer };
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(state['group:9'].pendingWakeTimer, null);
});

await okAsync('真实时间在前、无时间条目在后，仍取真实最早（不许被 0 拉回去）', async () => {
  // 顺序反过来才咬得住：先有一条真实时间把 t 抬起来，再来一条没有 time 的消息。
  // 判据写成 mt >= 0 时，第二条会把 t 归零 —— wake-guard 于是认为「最早一条刚到达」，
  // 「刚回过又来了新消息」永远判成还在处理中。
  const conv = new Map([['group:1', { wakeConfig: {}, unread: [{ time: 7 }, {}], recentMessages: [] }]]);
  const { routes, calls } = mk({ deps: { socialV2: { conversations: conv } } });
  await routes['/api/socialV2/states'].run();
  assert.equal(calls.send[0].body.conversations[0].firstUnreadAt, 7);
});

await okAsync('首次唤醒且请求原因已是 bootstrap 时，日志不拼「已升级」', async () => {
  const { routes, calls, state } = mk({ deps: { readBody: async () => ({ key: 'group:9', reason: 'bootstrap' }) } });
  state['group:9'] = {};
  await routes['/api/socialV2/wake'].run({ req: {} });
  assert.equal(calls.send[0].body.reason, 'bootstrap');
  assert.ok(!calls.logs.some((l) => l.includes('已升级为 bootstrap')), '不该出现「请求原因 bootstrap 已升级为 bootstrap」');
});

console.log(`\n${pass} 条通过${process.exitCode ? '（有失败）' : ''}`);