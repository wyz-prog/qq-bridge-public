// 第 132 批直测：handleModelFailure / socialLoopTick / sendToQQ / sendBurstToQQ
//
// handleModelFailure 是全仓最贵的分支树：判错一次就是「把好档隔离一整天」或「坏档原地无限撞」。
// 所以这里不测函数体（体是逐字搬的），只钉「分支顺序 + 罚不罚这一档」这两件事，
// 因为它们靠的是注入进来的判定函数与共享 Map/Set，接错一条就静默走偏。
import assert from 'node:assert/strict';
import { createHandleModelFailure } from '../src/bridge-model-failure.js';
import { createSocialLoopTick } from '../src/bridge-social-loop.js';
import { createSendToQQ } from '../src/bridge-send-text.js';
import { createSendBurstToQQ } from '../src/bridge-send-burst.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

// ───────────────────── handleModelFailure ─────────────────────
console.log('handleModelFailure');

function mkFail(flags = {}) {
  const seen = {
    pause: 0, noteFail: [], coolDown: [], advance: 0, parked: 0, quotaHandler: 0, outcome: [], log: [],
    raccoon: [],
  };
  const F = () => false;
  const deps = {
    isDailyQuotaError: flags.isDailyQuotaError || F,
    sessionModelCache: new Map(),
    logThrottled: (k, ms, m) => seen.log.push(m),
    noteTierFailure: (t) => seen.noteFail.push(t),
    modelChainCapFails: new Map(),
    modelChainCursor: new Map(),
    modelAppliedSessions: new Set(),
    codeartsConcurrencyWaits: new Map(),
    familyOfProvider: () => 'fam',
    isUpstreamRateLimit: flags.isUpstreamRateLimit || F,
    cooldownFamilyTargets: flags.cooldownFamilyTargets || (() => []),
    nextTierOutsideFamily: flags.nextTierOutsideFamily || (() => -1),
    log: (m) => seen.log.push(m),
    modelTierQuarantine: new Map(),
    nextMidnightTs: () => Date.now() + 86400000,
    quarantineProvider: () => {},
    tierHealth: new Map(),
    shouldReactToTierFailure: F,
    pauseModelUntilTomorrow: () => { seen.pause += 1; },
    resolveModelChain: () => [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'n' }],
    modelChainIndexOf: () => 0,
    attributeFailureTier: flags.attributeFailureTier || (() => ({ tier: 'p/m', corrected: false, provider: 'p' })),
    isTierQuotaExhausted: flags.isTierQuotaExhausted || F,
    isContentRefusal: flags.isContentRefusal || F,
    isImageModalityReject: flags.isImageModalityReject || F,
    isTransportFailure: flags.isTransportFailure || F,
    isAccountGatedTier: flags.isAccountGatedTier || F,
    isUpstreamConnFailure: flags.isUpstreamConnFailure || F,
    recordTierOutcome: (t, kind) => seen.outcome.push([t, kind]),
    isTierThrottled: flags.isTierThrottled || F,
    isTierHardFail: flags.isTierHardFail || F,
    isModelRouteErrorMsg: F,
    parkOnAllFailed: () => { seen.parked += 1; },
    ensureChatModel: async () => {},
    coolDownTier: (t, msg) => seen.coolDown.push(t),
    isCapacityErrorMsg: flags.isCapacityErrorMsg || F,
    isCodeArtsConcurrency: flags.isCodeArtsConcurrency || F,
    isUpstreamSoftFailMsg: flags.isUpstreamSoftFailMsg || F,
    modelSeesImages: () => true,
    resolveQuarantineScope: () => ({}),
    chainPolicy: () => ({ capFallbackN: 3 }),
    adaptiveRegulateCfg: () => ({}),
    recentBadCount: () => 0,
    noteReactiveFailure: () => {},
    otherFailureKeysOf: () => [],
    resolveSessionModel: () => ({ provider: 'p', model: 'm' }),
    SESSION_MODEL_CACHE_TTL_MS: 10 * 60_000,
    handleQuotaExhausted: () => { seen.quotaHandler += 1; return { switched: null, reason: '额度耗尽' }; },
    softFailStreak: new Map(),
    VISION_BLIND_TIERS: new Set(),
    advanceModelChain: () => { seen.advance += 1; return 'q/n'; },
    saveModelChainState: () => {},
    quarantineTier: () => {},
    smartRegulate: () => {},
    noteRaccoonRisk: flags.noteRaccoonRisk || ((m) => seen.raccoon.push(m)),
  };
  return { fn: createHandleModelFailure(deps), seen };
}

await ok('日配额耗尽：直接熔断到次日，不在链上空转、也不罚某一档', () => {
  const env = mkFail({ isDailyQuotaError: () => true });
  const r = env.fn('group:1', 'daily quota exceeded', 'sess-1');
  assert.equal(r.reason, '日配额耗尽');
  assert.equal(env.seen.pause, 1);
  assert.equal(env.seen.advance, 0);
  assert.deepEqual(env.seen.noteFail, []);
});

await ok('内容拒答：不记 tier 失败（拒答不代表这档坏了）', () => {
  const env = mkFail({ isContentRefusal: () => true });
  env.fn('group:1', 'content refused by policy', 'sess-1');
  assert.deepEqual(env.seen.noteFail, []);
  assert.deepEqual(env.seen.outcome, []);
});

await ok('通道未就绪：短冷却 + 换档，不隔离 provider', () => {
  const env = mkFail({ isTransportFailure: () => true });
  const r = env.fn('group:1', 'client not logged in', 'sess-1');
  assert.equal(r.reason, '通道未就绪');
  assert.deepEqual(env.seen.coolDown, ['p/m']);
  assert.equal(env.seen.advance, 1);
});

await ok('码道并发槽首次占满：给 waitMs 65000，不换档', () => {
  const env = mkFail({ isCodeArtsConcurrency: () => true });
  const r = env.fn('group:1', 'TM.00001041', null);
  assert.equal(r.reason, '并发槽位占满');
  assert.equal(r.waitMs, 65000);
  assert.equal(env.seen.advance, 0);
});

await ok('上游软失败：第 1 次同档快重试 3s，第 2 次才冷却换档', () => {
  const env = mkFail({ isUpstreamSoftFailMsg: () => true });
  const first = env.fn('group:1', 'AI服务异常', null);
  assert.equal(first.waitMs, 3000);
  assert.equal(env.seen.advance, 0);
  const second = env.fn('group:1', 'AI服务异常', null);
  assert.equal(second.reason, '上游软失败（连续两次）');
  assert.equal(env.seen.advance, 1);
});

await ok('额度耗尽：交给 handleQuotaExhausted（隔离范围由它算，不在这里抢）', () => {
  const env = mkFail({ isTierQuotaExhausted: () => true });
  env.fn('group:1', 'usage limit reached', 'sess-1');
  assert.equal(env.seen.quotaHandler, 1);
  assert.equal(env.seen.advance, 0);
});

await ok('raccoon 整号风控失败：回喂 risk-guard 独立冷却（内部会话链 #208）', () => {
  const env = mkFail({ attributeFailureTier: () => ({ tier: 'raccoon/sn-sensenova-6-9-flash', corrected: false, provider: 'raccoon' }) });
  const msg = '学习会话 turn 未正常完成：error｜raccoon: 账号暂时受限，请等待上游解除限制后再试（200109）';
  env.fn('slang:learner', msg, 'sess-1');
  assert.equal(env.seen.raccoon.length, 1, '风控码必须回喂一次 risk-guard');
  assert.match(env.seen.raccoon[0], /200109|raccoon/);
});

await ok('非 raccoon 失败：不回喂 risk-guard', () => {
  const env = mkFail({ attributeFailureTier: () => ({ tier: 'p/m', corrected: false, provider: 'p' }) });
  env.fn('group:1', '503 容量不足', 'sess-1');
  assert.deepEqual(env.seen.raccoon, []);
});

await ok('raccoon 回喂抛错：不连累主链，留节流日志', () => {
  const env = mkFail({
    attributeFailureTier: () => ({ tier: 'raccoon/x', corrected: false, provider: 'raccoon' }),
    noteRaccoonRisk: () => { throw new Error('guard down'); },
  });
  assert.doesNotThrow(() => env.fn('slang:learner', 'raccoon: 200109 受限', 'sess-1'));
  assert.ok(env.seen.log.some((m) => /risk-guard 失败/.test(m)), '应留一条回喂失败日志');
});

// ───────────────────── socialLoopTick ─────────────────────
console.log('socialLoopTick');

await ok('社交关闭：一个分支都不进（不扫会话、不回访）', () => {
  let followUps = 0;
  const st = new Map();
  const fn = createSocialLoopTick({
    log: () => {}, randInt: () => 1, decideWake: () => null, WAKE_SCENES: [], formatScoreLine: () => '',
    topicUrgency: () => 0, markTopicMentioned: (t) => t, isSocialEnabled: () => false,
    tryFollowUp: () => { followUps += 1; }, socialState: (k) => st.get(k) || {}, pendingTopicsFor: () => [],
    wakeScoreConfig: () => ({}), flushPendingTopics: () => {}, enterActive: () => {},
    roleHintForTurn: () => '', buildProactivePrompt: () => '', scheduleSocialReply: () => {},
    triggerActiveDurationExit: () => {}, isMustReplyText: () => false, appendSummary: () => {},
    buildBatchPrompt: () => '', buildProbePrompt: () => '', leaveActive: () => {},
    social: { sessions: {} }, cfg: {}, pendingTopics: [],
    getPendingTopics: () => [], setPendingTopics: () => {},
    getState: () => ({ sessions: {} }),
  });
  assert.doesNotThrow(() => fn());
  assert.equal(followUps, 0);
});

await ok('场所分流：群聊进观望主动判定、私聊/未知键不串群聊分支（venueOf）', () => {
  const states = new Map([['group:1', {}], ['private:1', {}], ['weird:9', {}]]);
  const recent = new Map([['group:1', []], ['private:1', []], ['weird:9', []]]);
  let active = 0, scheduled = 0;
  const fn = createSocialLoopTick({
    log: () => {}, randInt: () => 1, decideWake: () => ({ trigger: false }), WAKE_SCENES: { PROACTIVE: 'p' },
    formatScoreLine: () => '', topicUrgency: () => 0, markTopicMentioned: (t) => t, isSocialEnabled: () => true,
    tryFollowUp: () => {},
    socialState: (k) => states.has(k)
      ? { phase: k === 'private:1' ? 'active' : 'idle', proactiveUnanswered: 0, proactiveAwaitingSince: 0, proactiveNextCheckAt: 0, lastProactiveAt: 0, nextCheckAt: 0, lastCheckAt: 0 }
      : {},
    pendingTopicsFor: () => [], wakeScoreConfig: () => ({}), flushPendingTopics: () => {},
    enterActive: () => { active += 1; },
    roleHintForTurn: () => '', buildProactivePrompt: () => '', scheduleSocialReply: () => { scheduled += 1; },
    triggerActiveDurationExit: () => false, isMustReplyText: () => false, appendSummary: () => {},
    buildBatchPrompt: () => '', buildProbePrompt: () => '', leaveActive: () => {},
    social: { states, recentMessages: recent }, cfg: {}, pendingTopics: [],
    getPendingTopics: () => [], setPendingTopics: () => {}, getState: () => ({ sessions: {} }),
  });
  assert.doesNotThrow(() => fn());
  assert.equal(active, 0, '群聊未被触发开口，不应进活跃');
  assert.equal(scheduled, 0, '不应排主动回复');
});

// ───────────────────── sendToQQ ─────────────────────
console.log('sendToQQ');

function mkSendText(over = {}) {
  const seen = { failed: [], logged: [] };
  const failedMap = new Map();
  return {
    seen,
    fn: createSendToQQ({
      stripQuotedEcho: (t) => t,
      shapeOutbound: () => [],
      lastSendFailed: { set: (k, v) => { failedMap.set(k, v); seen.failed.push([k, v]); } },
      log: (m) => seen.logged.push(m),
      guardEgress: () => ({ ok: true }),
      describeHits: () => '',
      protectFaceTags: (t) => t,
      splitForQQ: (t) => [t],
      restoreFaceTags: (t) => t,
      recentSendLedger: [],
      isDuplicateSend: () => false,
      openRecallWindow: () => {},
      captureSendGuard: () => () => {},
      consumeAppraisalTag: (k, m) => m,
      redactKnownTokensOnly: (t) => t,
      restoreInboundText: (k, t) => t,
      cleanOutbound: () => ({ ok: true, text: 'hi' }),
      saveSendLedgerSoon: () => {},
      buildSdkOutSegments: () => [],
      cfg: { snowluma: {} },
      bot: {},
      STATE_DIR: 'D:/state',
      appendActivity: () => {},
      withTimeout: (p) => p,
      SEND_TIMEOUT_MS: 1000,
      aiSent: new Set(),
      sleep: async () => {},
      getSendChain: () => Promise.resolve(),
      setSendChain: () => {},
      ...over,
    }),
  };
}

await ok('整形后为空：返回 false 并记「这次没发出去」', async () => {
  const env = mkSendText();
  const r = await env.fn('group:1', '随便');
  assert.equal(r, false);
  assert.deepEqual(env.seen.failed, [['group:1', true]]);
});

await ok('出口检查拦截：返回 false，不抛错（不连累消息流）', async () => {
  const env = mkSendText({
    shapeOutbound: () => [{ type: 'text', data: { text: 'hi' } }],
    guardEgress: () => ({ ok: false, reason: '命中凭据' }),
  });
  const r = await env.fn('group:1', 'hi');
  assert.equal(r, false);
});

// ───────────────────── sendBurstToQQ ─────────────────────
console.log('sendBurstToQQ');

await ok('数字间隔入参：按 min/max 内取值发送，链被写回', async () => {
  const sent = [];
  let chainSets = 0;
  const fn = createSendBurstToQQ({
    guardEgress: () => ({ ok: true }),
    openRecallWindow: () => {},
    recentSendLedger: [],
    log: () => {},
    lastSendFailed: new Map(),
    randInt: (a, b) => b,
    captureSendGuard: () => () => {},
    cleanOutbound: () => ({ ok: true, hits: [] }),
    redactKnownTokensOnly: (t) => t,
    buildSdkOutSegments: (t) => [{ type: 'text', data: { text: t } }],
    saveSendLedgerSoon: () => {},
    bot: { sendGroupMessage: async (id, segs) => { sent.push([id, segs]); return { message_id: 1 }; } },
    sendChain: Promise.resolve(),
    getSendChain: () => Promise.resolve(),
    setSendChain: () => { chainSets += 1; },
    STATE_DIR: 'D:/state',
    withTimeout: (p) => p,
    SEND_TIMEOUT_MS: 1000,
    sleep: async () => {},
    cfg: { snowluma: {} },
  });
  const r = await fn('group:1', ['一', '二'], 10, 20);
  assert.equal(sent.length, 2);
  assert.equal(sent[0][0], 1);
  assert.ok(chainSets > 0);
  assert.ok(r !== undefined);
});

// ── 2026-12-20 补：src 拆成 parseBurstTiming / queueBurst 之后，对象式配置、幂等闸、
//    发送失败这三段一条用例都没有，行覆盖从 100% 掉到 82.2%。
function mkBurst(over = {}) {
  let chain = Promise.resolve();
  const ctx = {
    sent: [],
    sleeps: [],
    logs: [],
    acts: [],
    failed: new Map(),
    fn: null,
  };
  ctx.fn = createSendBurstToQQ({
    guardEgress: () => ({ ok: true, text: undefined }),
    openRecallWindow: () => {},
    recentSendLedger: new Map(),
    log: (...a) => ctx.logs.push(a.join(' ')),
    lastSendFailed: ctx.failed,
    randInt: (a, b) => b,
    captureSendGuard: () => () => {},
    cleanOutbound: () => ({ ok: true, hits: [] }),
    redactKnownTokensOnly: (t) => t,
    buildSdkOutSegments: (t) => [{ type: 'text', data: { text: t } }],
    saveSendLedgerSoon: () => {},
    bot: { sendGroupMessage: async (id, segs) => { ctx.sent.push([id, segs]); return { message_id: 7 }; } },
    getSendChain: () => chain,
    setSendChain: (p) => { chain = p; },
    STATE_DIR: 'D:/state',
    withTimeout: (p) => p,
    SEND_TIMEOUT_MS: 1000,
    sleep: async (ms) => { ctx.sleeps.push(ms); },
    cfg: { snowluma: {} },
    ...over,
  });
  return ctx;
}

await ok('对象式间隔配置：命中长间隔概率时走 longMin~longMax', async () => {
  const env = mkBurst({ guardEgress: (d, x) => ({ ok: true, text: x.text }) });
  const oldRandom = Math.random;
  Math.random = () => 0; // 0 < longProb → 命中长间隔
  try {
    const r = await env.fn('group:1', ['一', '二'], {
      burstIntervalMinMs: 100, burstIntervalMaxMs: 300,
      longGapMinMs: 5000, longGapMaxMs: 9000, longGapProbability: 1,
    });
    assert.equal(env.sent.length, 2);
    assert.deepEqual(env.sleeps, [9000], '长间隔取 longMax');
    assert.deepEqual(r.ids, ['7', '7'], 'ids 挂成不可枚举属性');
    assert.equal(Object.keys(r).includes('ids'), false, 'ids 不可枚举');
  } finally {
    Math.random = oldRandom;
  }
});

await ok('对象式配置缺省：min 兜底 1000、longMax 跟着 longMin', async () => {
  const env = mkBurst();
  const oldRandom = Math.random;
  Math.random = () => 0.999; // 不命中长间隔
  try {
    await env.fn('group:1', ['一', '二'], { longGapProbability: 0.5 });
    assert.deepEqual(env.sleeps, [1000], 'burstIntervalMinMs 缺省 1000，max 跟 min');
  } finally {
    Math.random = oldRandom;
  }
});

await ok('幂等闸：近期发过同句 → 跳过不发，并记一笔活动', async () => {
  const env = mkBurst({
    isDuplicateSend: () => true,
    appendActivity: (s) => env.acts.push(s),
  });
  const r = await env.fn('group:1', ['同一句话']);
  assert.equal(env.sent.length, 0, '重复句不发');
  assert.equal(r.length, 0);
  assert.equal(env.acts.length, 1, '记一笔「闸拦下」活动');
  assert.match(env.acts[0], /幂等闸拦下/, '活动文案说清是幂等闸');
});

await ok('发送失败：写日志 + 记 lastSendFailed，不抛出、不阻断后续', async () => {
  const env = mkBurst({
    bot: { sendGroupMessage: async () => { throw new Error('network down'); } },
  });
  const r = await env.fn('group:1', ['一句']);
  assert.equal(env.logs.length, 1, '失败必须留一条日志');
  assert.match(env.logs[0], /QQ 发送失败/, '日志点明是发送失败');
  assert.equal(env.failed.get('group:1'), true, 'lastSendFailed 必须记上（否则调用方以为发出去了）');
  assert.equal(r.length, 0);
});

console.log(`\n全部通过：${pass} 组`);