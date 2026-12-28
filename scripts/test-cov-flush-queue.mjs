// test-cov-flush-queue — outbound-flush-queue 的补投分支直测。
//
// 为什么单开一份：createFlushQueue(deps) 是纯闭包注入，所有依赖都能造假，
// 但 CI 里行覆盖只有 19.x（地板 20，跌 0.53）。没走到的都是失败路径：
// 未授权跳过、回执去重、投递失败放回队列、抛异常放回、重试退避三档。
// 这些路径靠整链重测试撞不全，而它们恰恰是最容易写错的地方（丢消息）。
import assert from 'node:assert/strict';
import test from 'node:test';

const { createFlushQueue } = await import('../src/outbound/outbound-flush-queue.js');

function makeDeps(over = {}) {
  const state = {
    flushAgain: false,
    flushing: false,
    queued: new Map(),
    retries: new Map(),
    logs: [],
    delivered: [],
    cfg: { name: 'fake-cfg' },
    mode: 'active',
  };
  const deps = {
    getFlushQueueAgain: () => state.flushAgain,
    setFlushQueueAgain: (v) => { state.flushAgain = v; },
    getFlushingQueue: () => state.flushing,
    setFlushingQueue: (v) => { state.flushing = v; },
    cfg: state.cfg,
    currentMode: () => state.mode,
    deliverPrompt: async (key, text) => { state.delivered.push({ key, text }); return { ok: true }; },
    getSocialV2State: () => ({ replyReceipt: null, unread: 0 }),
    isStaleWakeAfterReceipt: () => false,
    log: (m) => state.logs.push(m),
    modeAllowed: () => true,
    queueRetries: state.retries,
    queued: state.queued,
    ...over,
  };
  return { deps, state };
}

test('单飞：正在 flush 时再调只置尾沿标志，不并发跑', async () => {
  const { deps, state } = makeDeps();
  state.flushing = true;
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.flushAgain, true);
  assert.equal(state.delivered.length, 0);
});

test('正常投递：一条成功即 sent=1，重试计数清零，队列被清空', async () => {
  const { deps, state } = makeDeps();
  state.queued.set('private:1', [{ promptText: 'hi' }]);
  state.retries.set('private:1', 3);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.delivered.length, 1);
  assert.equal(state.delivered[0].text, 'hi');
  assert.equal(state.retries.has('private:1'), false);
  assert.equal(state.queued.size, 0);
  assert.equal(state.flushing, false);
});

test('群聊合并：多条 wakeReason 只投最后一条，普通提醒全投', async () => {
  const { deps, state } = makeDeps();
  state.queued.set('group:9', [
    { promptText: 'w1', wakeReason: 'a' },
    { promptText: '普通', wakeReason: '' },
    { promptText: 'w2', wakeReason: 'b' },
    { promptText: 'w3', wakeReason: 'c' },
  ]);
  const run = createFlushQueue(deps);
  await run();
  const texts = state.delivered.map((d) => d.text);
  assert.deepEqual(texts, ['普通', 'w3']); // 保留最后一条 wakeReason + 非唤醒项
  assert.ok(state.logs.some((l) => l.includes('队列合并')));
});

test('未授权会话：跳过且不投递', async () => {
  const { deps, state } = makeDeps({ modeAllowed: () => false });
  state.queued.set('group:1', [{ promptText: 'x' }]);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.delivered.length, 0);
  assert.ok(state.logs.some((l) => l.includes('补投跳过未授权会话')));
});

test('回执去重：回执后无新未读的旧唤醒不再重放', async () => {
  const { deps, state } = makeDeps({ isStaleWakeAfterReceipt: () => true });
  state.queued.set('private:2', [{ promptText: 'old', wakeReason: '早先的' }]);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.delivered.length, 0);
  assert.ok(state.logs.some((l) => l.includes('回执后无新未读')));
});

test('投递失败：剩余项放回队列、失败计数 +1，并排一次退避重试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { deps, state } = makeDeps({ deliverPrompt: async () => ({ ok: false, error: 'DSH 挂了' }) });
  state.queued.set('group:3', [{ promptText: 'a' }, { promptText: 'b' }]);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.retries.get('group:3'), 1);
  const back = state.queued.get('group:3');
  assert.equal(back.length, 2, '失败的那条和后面的都要放回，不能丢');
  assert.ok(state.logs.some((l) => l.includes('补投失败')));
});

test('抛异常：同样放回并 +1，且不把异常抛出去', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { deps, state } = makeDeps({ deliverPrompt: async () => { throw new Error('炸了'); } });
  state.queued.set('private:4', [{ promptText: 'a' }]);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.retries.get('private:4'), 1);
  assert.equal(state.queued.get('private:4').length, 1);
  assert.ok(state.logs.some((l) => l.includes('补投异常')));
});

test('重试超过 5 次：转 60 秒一次，不再快速退避', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { deps, state } = makeDeps({ deliverPrompt: async () => ({ ok: false, error: '还挂着' }) });
  state.queued.set('group:5', [{ promptText: 'a' }]);
  state.retries.set('group:5', 5); // 这一次之后到 6
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.retries.get('group:5'), 6);
  assert.ok(state.logs.some((l) => l.includes('暂停快速重试')));
});

test('尾沿：flush 期间来新请求且队列非空，200ms 后再跑一轮', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // 注意：createFlushQueue 在构造时就捕获了 deps.deliverPrompt，事后再改 deps 无效，
// 所以「模拟 flush 期间来新请求」必须写在 makeDeps 的注入里。
  let firstDone = false;
  const { deps, state } = makeDeps({
    deliverPrompt: async (key, text) => {
      state.delivered.push({ key, text });
      if (!firstDone) {
        firstDone = true;
        state.flushAgain = true;
        state.queued.set('private:6', [{ promptText: 'second' }]);
      }
      return { ok: true };
    },
  });
  state.queued.set('private:6', [{ promptText: 'first' }]);
  const run = createFlushQueue(deps);
  await run();
  assert.equal(state.flushAgain, false, '要清掉尾沿标志');
  t.mock.timers.tick(200); // 触发排好的下一轮
  await new Promise((r) => setImmediate(r));
  assert.equal(state.delivered.length, 2);
  assert.equal(state.delivered[1].text, 'second');
});