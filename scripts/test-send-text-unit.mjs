// bridge-send-text.js 纯函数直测（搬家切片后覆盖回落的补账）。
// 只测零依赖的 isRetriableSendError：连接层断才允许重发一次，超时类刻意不重试（防双发）。
// createSendToQQ 工厂需喂 20+ deps 桩，留给后续直测，本文件不碰生产 state/。
import assert from 'node:assert/strict';
import { isRetriableSendError, createSendToQQ } from '../src/bridge-send-text.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 连接层确定没送达 → 可重发
const retriable = [
  'ECONNREFUSED',
  'ECONNRESET',
  'socket hang up',
  'fetch failed',
  'network error',
  'WebSocket 1006 abnormal closure',
  '未连接到 OneBot',
  'bot session is not open',
  'ECONNREFUSED: 本地 3001 端口拒绝',
];
for (const m of retriable) {
  ok(`可重发：${m.slice(0, 32)}`);
  assert.equal(isRetriableSendError(m), true);
}

// 超时类：消息可能已在路上，重发=老大收到两遍，刻意排除
const nonRetriable = [
  'ETIMEDOUT',
  'Read timed out',
  '504 Gateway Timeout',
  'timeout of 15000ms exceeded',
  '请求超时',
  'QQ发送 group:100600 超时未回应',
  'private:1006xx 发送超时 17000001006',
  '',
  undefined,
  null,
];
for (const m of nonRetriable) {
  ok(`不重发：${m === undefined ? 'undefined' : m === null ? 'null' : JSON.stringify(m)}`);
  assert.equal(isRetriableSendError(m), false);
}

// 大小写不敏感
ok('大小写不敏感：econnreset');
assert.equal(isRetriableSendError('econnreset'), true);

// ── createSendToQQ 工厂早退分支（不触达发送链/幂等闸，桩全部内存桩，不碰 state/）──
function factoryDeps(over = {}) {
  const lastSendFailed = { setCalls: [], set(k, v) { this.setCalls.push([k, v]); }, delete() {} };
  return {
    stripQuotedEcho: (x) => x,
    shapeOutbound: () => ['x'],
    lastSendFailed,
    log() {},
    guardEgress: () => ({ ok: true }),
    describeHits: () => '',
    protectFaceTags: (t) => ({ text: t, tags: [] }),
    splitForQQ: (t) => [t],
    restoreFaceTags: (p) => p,
    recentSendLedger: { get: () => [], set() {} },
    isDuplicateSend: () => false,
    openRecallWindow() {},
    captureSendGuard: () => () => {},
    consumeAppraisalTag: (_k, m) => m,
    redactKnownTokensOnly: (x) => x,
    restoreInboundText: (_k, x) => x,
    cleanOutbound: () => ({ ok: true, text: 'x' }),
    saveSendLedgerSoon() {},
    buildSdkOutSegments: (p) => [p],
    appendActivity() {},
    cfg: {},
    bot: {},
    getSendChain: () => Promise.resolve(),
    setSendChain: () => {},
    STATE_DIR: '',
    withTimeout: (p) => p,
    SEND_TIMEOUT_MS: 1000,
    aiSent: { record() {} },
    sleep: async () => {},
    ...over,
  };
}

// ① 出站整形后为空 → 不发送，记失败
{
  const deps = factoryDeps({ shapeOutbound: () => [] });
  const send = createSendToQQ(deps);
  assert.equal(await send('private:123', 'hi'), false);
  assert.ok(deps.lastSendFailed.setCalls.length === 1);
  ok('工厂：整形为空 → 拒绝并记失败');
}
// ② 剥引用后全是空 → 不发空消息
{
  const deps = factoryDeps({ restoreInboundText: () => '' });
  const send = createSendToQQ(deps);
  assert.equal(await send('private:123', 'hi'), false);
  ok('工厂：内容全是引用回显 → 拒绝');
}
// ③ 路径拦截（cleanOutbound 不 ok）→ 记失败
{
  const deps = factoryDeps({ cleanOutbound: () => ({ ok: false, error: '路径命中凭据' }) });
  const send = createSendToQQ(deps);
  assert.equal(await send('private:123', 'hi'), false);
  ok('工厂：路径拦截 → 拒绝');
}
// ④ 出口检查不 ok → 记失败
{
  const deps = factoryDeps({ guardEgress: () => ({ ok: false, reason: '含地址', hits: [] }) });
  const send = createSendToQQ(deps);
  assert.equal(await send('group:456', 'hi'), false);
  ok('工厂：出口检查拦截 → 拒绝');
}

// ── 发送串行链（117-168）：内存桩走通成功 / 可重发重试 / 失败 catch / 重复拦截，不触达真实 bot 与 state/ ──
// sendToQQ 返回外层 getSendChain()，链内 async 箭头挂在其后；桩保存链，测试里 await 链跑完。
function chainDeps(over = {}) {
  const deps = factoryDeps();
  let chain = Promise.resolve();
  deps.getSendChain = () => chain;
  deps.setSendChain = (p) => { chain = p; };
  deps.chain = () => chain;
  return { ...deps, ...over };
}

// ⑤ 正常成功（private）：走 async 箭头、sendOnce、回执记账、撤回窗口、then(sleep)
{
  const calls = { record: 0, recall: 0 };
  const deps = chainDeps({
    aiSent: { record() { calls.record += 1; } },
    openRecallWindow() { calls.recall += 1; },
    bot: { sendPrivateMessage: async () => ({ message_id: 'm1' }) },
  });
  const send = createSendToQQ(deps);
  await send('private:123', 'hi');
  await deps.chain();
  assert.equal(calls.record, 1);
  assert.equal(calls.recall, 1);
  ok('发送链：成功发送 → 记账 + 开撤回窗口');
}

// ⑥ 连接层可重发错误：第一次 ECONNREFUSED，1.5s 后重试成功（sleep 桩空转，不等真实延时）
{
  const tries = { n: 0 };
  const deps = chainDeps({
    sleep: async () => {},
    bot: {
      sendPrivateMessage: async () => {
        tries.n += 1;
        if (tries.n === 1) throw new Error('ECONNREFUSED: 拒绝连接');
        return { message_id: 'm2' };
      },
    },
  });
  const send = createSendToQQ(deps);
  await send('private:123', 'hi');
  await deps.chain();
  assert.equal(tries.n, 2);
  ok('发送链：连接层断 → 重试一次成功');
}

// ⑦ 不可重发错误（超时）：throw 后进 catch 记失败，不重试
{
  const failed = { n: 0 };
  const deps = chainDeps({
    lastSendFailed: { setCalls: [], set(k) { failed.n += 1; this.setCalls.push(k); }, delete() {} },
    bot: { sendGroupMessage: async () => { throw new Error('ETIMEDOUT 读超时'); } },
  });
  const send = createSendToQQ(deps);
  await send('group:456', 'hi');
  await deps.chain();
  assert.equal(failed.n, 1);
  ok('发送链：超时不可重发 → catch 记失败');
}

// ⑧ 重复拦截：幂等闸命中 → 静默丢弃，不调 bot 发送
{
  const sent = { n: 0 };
  const deps = chainDeps({
    isDuplicateSend: () => true,
    bot: { sendGroupMessage: async () => { sent.n += 1; return { message_id: 'm3' }; } },
  });
  const send = createSendToQQ(deps);
  await send('group:456', 'hi');
  await deps.chain();
  assert.equal(sent.n, 0);
  ok('发送链：幂等闸重复 → 不发送');
}

console.log(`\n${n} 条全绿`);
