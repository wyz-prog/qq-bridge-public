// 直测 bridge-social-legacy-inbound.js（第 68 刀）
// 这块是一代入站状态机，重点钉：五条出口、st 就地改写、以及本轮修掉的 TDZ。
import assert from 'node:assert/strict';
import { createSocialLegacyInbound } from '../src/bridge-social-legacy-inbound.js';

function makeDeps(over = {}) {
  const calls = [];
  const rec = (name) => (...args) => { calls.push({ name, args }); };
  const states = new Map();
  const deps = {
    isSocialEnabled: () => true,
    appendRecentMessage: rec('appendRecentMessage'),
    isImageMedia: (m) => m?.type === 'image',
    fetchMediaData: async () => [],
    autoRememberViewed: rec('autoRememberViewed'),
    absorbPendingTopic: rec('absorbPendingTopic'),
    socialState: (k) => {
      if (!states.has(k)) states.set(k, { phase: 'idle', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
      return states.get(k);
    },
    log: rec('log'),
    appendSummary: rec('appendSummary'),
    triggerActiveDurationExit: () => false,
    mediaHintFor: () => '',
    scheduleSocialReply: rec('scheduleSocialReply'),
    isDirectAddress: () => false,
    social: { recentMessages: new Map([['k1', [{ sender: '小明', time: Date.now() }]]]) },
    decideWake: () => ({ trigger: false, legacyTrigger: false }),
    WAKE_SCENES: { IDLE_MESSAGE: 'idle_message' },
    wakeScoreConfig: () => ({}),
    pendingTopicsFor: () => [],
    createTurnGate: () => ({ onEvent: rec('gateEvent') }),
    turnGates: new Map(),
    formatScoreLine: (s, d) => `[score=${d.trigger}]`,
    enterActive: rec('enterActive'),
    speakerLabelOf: ({ isOwner, sender }) => (isOwner ? '【管理员】' : sender),
    DIRECTION_HINT: 'DIR',
    pronounHintFor: () => 'PRON',
    buildContextBlock: () => 'CTX',
    MULTI_MSG_HINT: 'MULTI',
    SILENT_MARKER: '[沉默]',
    deliverPrompt: async (...a) => { calls.push({ name: 'deliverPrompt', args: a }); },
    ...over
  };
  const h = createSocialLegacyInbound(deps);
  return { h, calls, states, deps };
}

function baseArgs(over = {}) {
  return {
    key: 'k1',
    kind: 'group',
    event: { sender: { card: '小明' }, user_id: 12345 },
    cfg: { social: { activeReplyDelayMinMs: 2000, activeReplyDelayMaxMs: 8000, triggerProbability: 0.15 } },
    textContent: '你好',
    plainContent: '你好',
    quoteTargetIsSelf: false,
    isOwner: false,
    mediaList: null,
    messageRef: 'ref-1',
    roleHint: '',
    ...over
  };
}

let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`); };
const okAsync = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`); };

// ── 出口 0：不是社交模式 ──
ok('isSocialEnabled false → pass，零副作用', () => {
  const { h, calls } = makeDeps({ isSocialEnabled: () => false });
  return h(baseArgs()).then((r) => {
    assert.equal(r, 'pass');
    assert.equal(calls.length, 0);
  });
});

// ── 出口 1：退场中 ──
ok('exiting → handled，消息转摘要', async () => {
  const { h, calls, states } = makeDeps();
  states.set('k1', { phase: 'exiting', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  assert.equal(await h(baseArgs()), 'handled');
  const s = calls.find((c) => c.name === 'appendSummary');
  assert.deepEqual(s.args, ['k1', '小明', '你好', '你好', false, null, 'ref-1']);
  assert.match(calls.find((c) => c.name === 'log').args[0], /退场中/);
});

// ── 出口 2：活跃超时 ──
ok('active + 超时 → handled，转摘要', async () => {
  const { h, calls, states } = makeDeps({ triggerActiveDurationExit: () => true });
  states.set('k1', { phase: 'active', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  assert.equal(await h(baseArgs()), 'handled');
  assert.ok(calls.find((c) => c.name === 'appendSummary'));
  assert.match(calls.find((c) => c.name === 'log').args[0], /活跃超时/);
});

ok('active + 未超时 → 不转摘要', async () => {
  const { h, calls, states } = makeDeps({ triggerActiveDurationExit: () => false });
  states.set('k1', { phase: 'active', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  await h(baseArgs());
  assert.equal(calls.filter((c) => c.name === 'appendSummary').length, 0);
});

// ── 出口 3：活跃/试探 私聊即时投递（本轮修的 TDZ 点）──
await okAsync('active + 私聊 + roleHint 非空：不崩，前缀拼上', async () => {
  const { h, calls, states } = makeDeps();
  states.set('k1', { phase: 'active', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  assert.equal(await h(baseArgs({ kind: 'private', roleHint: 'ROLE' })), 'handled');
  const r = calls.find((c) => c.name === 'scheduleSocialReply');
  assert.equal(r.args[1], 'ROLE\n\n【管理员】'.replace('【管理员】', '') + '你好'); // isOwner=false → 无管理员标记
  assert.equal(r.args[1], 'ROLE\n\n你好');
  assert.equal(r.args[4], '私聊即时回应');
});

await okAsync('active + 私聊 + roleHint 空串：不加前缀（原文这里必抛 TDZ）', async () => {
  const { h, calls, states } = makeDeps();
  states.set('k1', { phase: 'active', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  assert.equal(await h(baseArgs({ kind: 'private', roleHint: '' })), 'handled');
  assert.equal(calls.find((c) => c.name === 'scheduleSocialReply').args[1], '你好');
});

ok('active + 群聊 → 只记日志，不投递', async () => {
  const { h, calls, states } = makeDeps();
  states.set('k1', { phase: 'active', proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
  assert.equal(await h(baseArgs({ kind: 'group' })), 'handled');
  assert.equal(calls.filter((c) => c.name === 'scheduleSocialReply').length, 0);
  assert.match(calls.find((c) => c.name === 'log').args[0], /活跃中收到消息/);
});

ok('probing 收到消息 → 回到 active 并清 probeDeadline', async () => {
  const { h, states } = makeDeps();
  const st = { phase: 'probing', probeDeadline: 12345, proactiveUnanswered: 0, proactiveAwaitingSince: 0 };
  states.set('k1', st);
  await h(baseArgs());
  assert.equal(st.phase, 'active');
  assert.equal(st.probeDeadline, 0);
  assert.ok(typeof st.lastActiveMessageAt === 'number' && st.lastActiveMessageAt > 0);
});

// ── 出口 4：观望未触发 ──
ok('观望 + 非直呼 + 评分不通过 → 转摘要 + 日志带评分行', async () => {
  const { h, calls } = makeDeps({ decideWake: () => ({ trigger: false, legacyTrigger: false }) });
  assert.equal(await h(baseArgs()), 'handled');
  assert.ok(calls.find((c) => c.name === 'appendSummary'));
  const lg = calls.find((c) => c.name === 'log').args[0];
  assert.match(lg, /观望中未触发/);
  assert.match(lg, /\[score=false\]/);
});

ok('观望 + 直呼 → 放行进活跃', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  assert.equal(await h(baseArgs()), 'handled');
  assert.ok(calls.find((c) => c.name === 'enterActive'));
  assert.equal(calls.filter((c) => c.name === 'appendSummary').length, 0);
});

ok('观望 + 评分放行（非 legacy）→ 多一行放行日志', async () => {
  const { h, calls } = makeDeps({ decideWake: () => ({ trigger: true, legacyTrigger: false }) });
  assert.equal(await h(baseArgs()), 'handled');
  const lgs = calls.filter((c) => c.name === 'log').map((c) => c.args[0]);
  assert.ok(lgs.some((x) => /由评分放行/.test(x)));
});

ok('观望 + legacy 触发 → 不打放行日志', async () => {
  const { h, calls } = makeDeps({ decideWake: () => ({ trigger: true, legacyTrigger: true }) });
  await h(baseArgs());
  assert.equal(calls.filter((c) => c.name === 'log' && /由评分放行/.test(c.args[0])).length, 0);
});

// ── 出口 5：触发成功后的投递 ──
await okAsync('触发 + 管理员私聊 → 直接 await deliverPrompt', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  await h(baseArgs({ kind: 'private', isOwner: true, roleHint: 'R' }));
  const d = calls.find((c) => c.name === 'deliverPrompt');
  assert.ok(d);
  assert.equal(d.args[0], 'k1');
  assert.match(d.args[1], /^R\n\n【群聊上下文】\nCTX/);
  assert.match(d.args[1], /【当前消息】【管理员】：你好/);
  assert.match(d.args[1], /【群聊上下文】\nCTX/);
  assert.match(d.args[1], /【当前消息】/);
  assert.deepEqual(d.args[2], { media: null });
});

await okAsync('触发 + 群聊 → scheduleSocialReply「触发进入活跃」', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  await h(baseArgs({ kind: 'group' }));
  const r = calls.find((c) => c.name === 'scheduleSocialReply');
  assert.equal(r.args[4], '触发进入活跃');
  assert.match(r.args[1], /【群聊上下文】/);
});

await okAsync('触发 + 管理员但群聊 → 走 scheduleSocialReply 而非 deliverPrompt', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  await h(baseArgs({ kind: 'group', isOwner: true }));
  assert.equal(calls.filter((c) => c.name === 'deliverPrompt').length, 0);
  assert.ok(calls.find((c) => c.name === 'scheduleSocialReply'));
});

await okAsync('触发 + 非直呼但有评分 → replyInstruction 是「决定是否回复」并带沉默标记', async () => {
  const { h, calls } = makeDeps({ decideWake: () => ({ trigger: true, legacyTrigger: false }) });
  await h(baseArgs({ kind: 'group' }));
  const r = calls.find((c) => c.name === 'scheduleSocialReply');
  assert.match(r.args[1], /决定是否回复/);
  assert.match(r.args[1], /\[沉默\]/);
});

await okAsync('直呼 → replyInstruction 是「请回复消息」，无沉默标记', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  await h(baseArgs({ kind: 'group' }));
  const r = calls.find((c) => c.name === 'scheduleSocialReply');
  assert.match(r.args[1], /请回复消息/);
  assert.equal(/\[沉默\]/.test(r.args[1]), false);
});

await okAsync('带 [引用 的文本 → directionHint 出现', async () => {
  const { h, calls } = makeDeps({ isDirectAddress: () => true });
  await h(baseArgs({ kind: 'group', textContent: '[引用 某人：原文] 你说的对', plainContent: '你说的对' }));
  assert.match(calls.find((c) => c.name === 'scheduleSocialReply').args[1], /DIR/);
});

// ── 共同副作用 ──
ok('appendRecentMessage 九个参数，第九个是 user_id 字符串', async () => {
  const { h, calls } = makeDeps({ isSocialEnabled: () => false });
  await h(baseArgs());
  assert.equal(calls.length, 0);
  const b = makeDeps();
  await b.h(baseArgs());
  const a = b.calls.find((c) => c.name === 'appendRecentMessage');
  assert.deepEqual(a.args, ['k1', '小明', '你好', '你好', false, false, null, 'ref-1', '12345']);
});

ok('私聊 → 建 turnGate 并喂一条 user/message', async () => {
  const { h, calls, deps } = makeDeps();
  await h(baseArgs({ kind: 'private' }));
  assert.ok(deps.turnGates.has('k1'));
  const ev = calls.find((c) => c.name === 'gateEvent');
  assert.deepEqual(ev.args[0], { type: 'user/message', id: 'ref-1', source: 'user' });
});

ok('群聊 → 不建 turnGate', async () => {
  const { h, deps } = makeDeps();
  await h(baseArgs({ kind: 'group' }));
  assert.equal(deps.turnGates.size, 0);
});

ok('proactiveAwaitingSince 超 30s → 连击清零', async () => {
  const { h, calls, states } = makeDeps();
  const st = { phase: 'idle', proactiveUnanswered: 5, proactiveAwaitingSince: Date.now() - 40_000 };
  states.set('k1', st);
  await h(baseArgs());
  assert.equal(st.proactiveUnanswered, 0);
  assert.equal(st.proactiveAwaitingSince, 0);
  assert.match(calls.find((c) => c.name === 'log').args[0], /连击清零/);
});

ok('proactiveAwaitingSince 不足 30s → 不清零', async () => {
  const { h, states } = makeDeps();
  const st = { phase: 'idle', proactiveUnanswered: 5, proactiveAwaitingSince: Date.now() - 10_000 };
  states.set('k1', st);
  await h(baseArgs());
  assert.equal(st.proactiveUnanswered, 5);
});

ok('含图片消息 → 触发后台识图', async () => {
  const seen = [];
  const { h } = makeDeps({ fetchMediaData: async (m) => { seen.push(m); return [{ id: 1 }]; } });
  await h(baseArgs({ mediaList: [{ type: 'image' }, { type: 'text' }] }));
  assert.deepEqual(seen, [[{ type: 'image' }]]);
});

ok('sender 兜底：card > nickname > user_id > 对方', async () => {
  const pick = async (sender, uid) => {
    const { h, calls } = makeDeps();
    await h(baseArgs({ event: { sender, user_id: uid } }));
    return calls.find((c) => c.name === 'appendRecentMessage').args[1];
  };
  assert.equal(await pick({ card: 'A', nickname: 'B' }, 7), 'A');
  assert.equal(await pick({ nickname: 'B' }, 7), 'B');
  assert.equal(await pick({}, 7), '7');
  assert.equal(await pick({}, undefined), '对方');
});

console.log(`\n${n} 条断言全部通过`);