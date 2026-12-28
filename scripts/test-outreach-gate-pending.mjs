// test-outreach-gate-pending.mjs —— 退避第一道前置 hasPendingInbound 的行为直测（2026-12-27）
//
// 背景：ecf9ab5e 把 hasPendingInbound 从「unread 非空」改成「unread 里有一条不是拍一拍」，
// 并补了 !st / 非数组 两条早退。这笔只带了静态扫描（test-inbound-ledger-coverage 查的是
// `.unread.push(` 有没有记账），没有任何行为用例，coverage 棘轮因此报 100%→86.36%。
// 这个测试把每条分支单独点一遍：拍一拍不算待回、真消息算、拿不到状态一律不拦。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvaluateOutreachGate } from '../src/bridge-evaluate-outreach-gate.js';

const NOW = 1e12;
const OC = { enabled: true, initGapMs: 60_000, maxBackoffMs: 600_000 };

// 默认状态：很久没收到、也没发过，coldStreak=2 → 一定是「主动找话」场景。
function storeWith(over = {}) {
  return {
    tryRecoverOutreach: () => {},
    getOutreach: () => ({ lastInboundAt: 0, lastOutboundAt: 0, coldStreak: 2, ...over }),
  };
}
function mkGate(over = {}) {
  const deps = {
    outreachBackoffMs: (streak) => (Number(streak) + 1) * 1000,
    intimacyCurrentOfV2: (_st, fallback) => fallback,
    backoffRatioFor: () => 1,
    resolveIntimacyEmotionConfig: () => ({}),
    getSocialV2State: () => null,
    intimacyDetailOfV2: () => ({ score: 50 }),
    isOwnerPrivateKey: (k) => k === 'private:owner',
    emotionStore: storeWith(),
    cfg: {},
    ...over,
  };
  return createEvaluateOutreachGate(deps);
}

const KEY = 'private:owner';
const MSGS = [{ role: 'user', content: '在吗' }];

test('unread 里有一条真消息 → 判「有人在等我回」，不拦', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [{ kind: 'text', text: '你好' }] }) });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'has-pending-inbound');
});

test('unread 里只有拍一拍 → 不算待回，照常走退避判定', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [{ kind: 'poke' }] }) });
  const r = gate(KEY, MSGS, null, OC, NOW);
  assert.equal(r.reason, 'initiative', '只被戳不该重开可发送回合');
});

test('unread 里 poke 与真消息混着 → 真消息说了算', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [{ kind: 'poke' }, { kind: 'text' }] }) });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'has-pending-inbound');
});

test('unread 里的空元素不会把判据打穿', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [null, { kind: 'poke' }] }) });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'initiative');
});

test('拿不到会话状态（null）→ 退回原判据，不误拦', () => {
  const gate = mkGate({ getSocialV2State: () => null });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'initiative');
});

test('unread 不是数组（状态形状变了）→ 同样不拦', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: 'oops' }) });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'initiative');
});

test('取状态抛错 → catch 兜住，不因注入失败误拦', () => {
  const gate = mkGate({ getSocialV2State: () => { throw new Error('状态注入挂了'); } });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).reason, 'initiative');
});

test('退避真的生效时：elapsed 小于 wait → hold=backoff 并带出 wait', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [] }) });
  // coldStreak=2 → wait 3000；lastOutboundAt = NOW-1000 → elapsed 1000 < 3000
  const gate2 = mkGate({
    outreachBackoffMs: () => 3000,
    emotionStore: storeWith({ lastOutboundAt: NOW - 1000, coldStreak: 2 }),
  });
  const r = gate2(KEY, MSGS, null, OC, NOW);
  assert.equal(r.hold, true);
  assert.equal(r.reason, 'backoff');
  assert.equal(r.wait, 3000);
  assert.equal(gate(KEY, MSGS, null, OC, NOW).hold, false);
});

test('亲密度算不出来（抛错）→ 沿用原退避，不放行也不多加', () => {
  const gate = mkGate({
    outreachBackoffMs: () => 3000,
    intimacyCurrentOfV2: () => { throw new Error('没有亲密度'); },
    getSocialV2State: () => ({ unread: [] }),
    emotionStore: storeWith({ lastOutboundAt: NOW - 1000, coldStreak: 2 }),
  });
  assert.equal(gate(KEY, MSGS, null, OC, NOW).wait, 3000);
});

test('maxBackoffMs 缺省时按原 wait 封顶（Math.max(...)||wait 那条兜底）', () => {
  const gate = mkGate({
    outreachBackoffMs: () => 3000,
    backoffRatioFor: () => 3,
    getSocialV2State: () => ({ unread: [] }),
    emotionStore: storeWith({ lastOutboundAt: NOW - 1, coldStreak: 2 }),
  });
  const r = gate(KEY, MSGS, null, { enabled: true, initGapMs: 60_000 }, NOW);
  assert.equal(r.wait, 3000, '没有 maxBackoffMs 时不该被放大到 9000');
});

test('三道早退：禁用 / 非私聊 / 没有消息', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [{ kind: 'text' }] }) });
  assert.equal(gate(KEY, MSGS, null, { enabled: false }, NOW).reason, 'disabled');
  assert.equal(gate('group:123', MSGS, null, OC, NOW).reason, 'not-private');
  assert.equal(gate(KEY, [], null, OC, NOW).reason, 'no-messages');
});

test('是回复、或刚收到消息 → 不是主动找话', () => {
  const gate = mkGate({ getSocialV2State: () => ({ unread: [] }) });
  assert.equal(gate(KEY, MSGS, 'msg-1', OC, NOW).reason, 'reply-or-recent-inbound');
  const fresh = mkGate({
    outreachBackoffMs: () => 3000,
    getSocialV2State: () => ({ unread: [] }),
    emotionStore: storeWith({ lastInboundAt: NOW - 1000, coldStreak: 0 }),
  });
  assert.equal(fresh(KEY, MSGS, null, OC, NOW).reason, 'reply-or-recent-inbound');
});
