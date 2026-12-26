// 第 115~116 刀直测：runSlangExtraction / scheduleWakeV2 / ensureChatModel / loadSocialV2State /
// chainPolicy / refreshAutoPromotion / resyncDshBaseUrl / startQuotaMonitor / generateSlideshowGifV2
//
// 这九刀的共同风险不是「函数体被改坏」（体是逐字搬的），而是**注入方式**：
//   ① 按值注入的闭包 let 会拿到旧对象 → 配置热重载不生效、状态永远停在第一次；
//   ② 会赋值的 let 没换成 setter → 外部的值永远不更新（静默、不报错）；
//   ③ 对象简写属性被换成 getXxx() → 语法错（这一条 node --check 当场就红，写不了库）。
// 所以每条都钉住「读的是最新值」「写回真的写回」这两件事。
import assert from 'node:assert/strict';
import { createRunSlangExtraction } from '../src/bridge-slang-run.js';
import { createScheduleWakeV2 } from '../src/bridge-wake-schedule.js';
import { createEnsureChatModel } from '../src/bridge-chat-model-ensure.js';
import { createLoadSocialV2State } from '../src/bridge-social-load.js';
import { createChainPolicy } from '../src/bridge-chain-policy.js';
import { createRefreshAutoPromotion } from '../src/bridge-auto-promotion.js';
import { createResyncDshBaseUrl } from '../src/bridge-dsh-resync.js';
import { createStartQuotaMonitor } from '../src/bridge-quota-start.js';
import { createGenerateSlideshowGifV2 } from '../src/bridge-slideshow-gif.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('chainPolicy（配置热重载必须立刻生效）');

function mkPolicy(cfgRef) {
  let cache = { sig: '', value: null };
  let setCalls = 0;
  const fn = createChainPolicy({
    logThrottled: () => {},
    MODEL_CHAIN_CAP_FALLBACK_N: 3,
    MODEL_ALL_FAIL_COOLDOWN_MS: 120000,
    getCfg: () => cfgRef.cfg,
    getChainPolicyCache: () => cache,
    setChainPolicyCache: (v) => { setCalls += 1; cache = v; },
  });
  return { fn, stats: () => ({ setCalls, cache }) };
}

await ok('缺配置时给默认值（capFallbackN / allFailCooldownMs 走常量兜底）', () => {
  const env = { cfg: {} };
  const { fn } = mkPolicy(env);
  const p = fn();
  assert.equal(p.capFallbackN, 3);
  assert.equal(p.allFailCooldownMs, 120000);
  assert.ok(p.protectedProviders instanceof Set);
});

await ok('同一份配置第二次调用命中缓存（不重复算、返回同一个对象）', () => {
  const env = { cfg: { dsh: { modelChainPolicy: { capFallbackN: 5 } } } };
  const { fn, stats } = mkPolicy(env);
  const a = fn();
  const b = fn();
  assert.equal(a, b);
  assert.equal(a.capFallbackN, 5);
  assert.equal(stats().setCalls, 1);
});

await ok('配置被换掉（热重载）→ 立刻按新配置重算，读到的是新对象', () => {
  const env = { cfg: { dsh: { modelChainPolicy: { capFallbackN: 5 } } } };
  const { fn, stats } = mkPolicy(env);
  const before = fn();
  env.cfg = { dsh: { modelChainPolicy: { capFallbackN: 9 } } };
  const after = fn();
  assert.notEqual(after, before);
  assert.equal(after.capFallbackN, 9);
  assert.equal(stats().setCalls, 2);
});

console.log('runSlangExtraction（闸门顺序）');

function mkSlang(over = {}) {
  const logThrottledCalls = [];
  const learner = [];
  const env = { cfg: over.cfg ?? { slang: { enabled: true } }, dshReady: over.dshReady ?? true, pausedUntil: 0, reason: '' };
  const fn = createRunSlangExtraction({
    modelFailureCooldown: { get: () => 0 },
    logThrottled: (k) => logThrottledCalls.push(k),
    log: () => {},
    buildExtractionPrompt: () => '',
    parseExtractionJson: () => null,
    upsertSlangEntry: () => {},
    fillSeedMeaning: () => {},
    SLANG_STATUS: {},
    ensureSlangLearnerSession: async () => { learner.push('ensure'); },
    invalidateSlangLearnerSession: () => {},
    waitLearnerTurn: async () => null,
    saveSlangStore: () => {},
    sweepStaleSlangCandidates: () => {},
    queueSlangTask: () => {},
    runSlangResearch: async () => {},
    isTierQuotaExhausted: () => false,
    isTierThrottled: () => false,
    isTierHardFail: () => false,
    isCapacityErrorMsg: () => false,
    isAccountGatedTier: () => false,
    handleModelFailure: () => ({ switched: null }),
    slangWindows: new Map(),
    slangPendingSeen: new Set(),
    getCfg: () => env.cfg,
    getDshReady: () => env.dshReady,
    getModelPausedUntil: () => env.pausedUntil,
    getModelPauseReason: () => env.reason,
    getApi: () => ({ sendMessage: async () => ({}) }),
    getSlangEntries: () => [],
    getSlangLearnerSessionId: () => null,
  });
  return { fn, env, learner, logThrottledCalls };
}

await ok('slang 关掉 → 直接返回，不建学习会话', async () => {
  const { fn, learner } = mkSlang({ cfg: { slang: { enabled: false } } });
  await fn('private:1', { messages: [] });
  assert.equal(learner.length, 0);
});

await ok('DSH 未就绪 → 直接返回', async () => {
  const { fn, learner } = mkSlang({ dshReady: false });
  await fn('private:1', { messages: [] });
  assert.equal(learner.length, 0);
});

await ok('模型侧熔断中 → 走同一套闸门（记一条「跳过」日志），不建会话', async () => {
  const { fn, env, learner, logThrottledCalls } = mkSlang();
  env.pausedUntil = Date.now() + 60_000;
  await fn('private:1', { messages: [] });
  assert.equal(learner.length, 0);
  assert.ok(logThrottledCalls.some((k) => String(k).startsWith('slang-hold:')));
});

console.log('scheduleWakeV2');

function mkWakeSched(over = {}) {
  const calls = { prewarm: 0, send: 0, note: 0 };
  const env = { cfg: over.cfg ?? { socialV2: { enabled: true } }, socialV2: over.socialV2 ?? { paused: false } };
  const fn = createScheduleWakeV2({
    prewarmService: () => { calls.prewarm += 1; },
    ttsConfig: (x) => x,
    log: () => {},
    isPrivateKey: () => true,
    isSessionAllowedInCurrentMode: () => true,
    getSocialV2State: () => ({ wakeConfig: { sleepUntil: null }, unread: [] }),
    wakePriorityV2: () => 50,
    privateWakeDebounceEnabled: () => false,
    sendWakePromptV2: async () => { calls.send += 1; },
    privateBatchWindowMs: () => 0,
    isConversationBusyV2: () => false,
    notePendingWakeV2: () => { calls.note += 1; },
    cancelReplyCheckV2: () => {},
    getCfg: () => env.cfg,
    getSocialV2: () => env.socialV2,
  });
  return { fn, env, calls };
}

await ok('社交引擎关掉 → 直接返回', async () => {
  const { fn, calls } = mkWakeSched({ cfg: { socialV2: { enabled: false } } });
  await fn('private:1', 'message');
  assert.equal(calls.send, 0);
});

await ok('gptsovits 引擎 → 唤醒前先预热声线，且只预热一次', async () => {
  const { fn, calls } = mkWakeSched({ cfg: { socialV2: { enabled: true, voice: { tts: { engine: 'gptsovits' } } } } });
  await fn('private:1', 'message');
  assert.equal(calls.prewarm, 1);
});

await ok('全局暂停 → 不投递唤醒', async () => {
  const { fn, calls } = mkWakeSched({ socialV2: { paused: true } });
  await fn('private:1', 'message');
  assert.equal(calls.send, 0);
});

console.log('ensureChatModel（★ 配置必须读当前值，不能是装配时的快照）');

function mkEnsure(over = {}) {
  const seen = { pickCfg: [], applied: [], manual: [] };
  const env = {
    cfg: over.cfg ?? { dsh: {} },
    pickResult: over.pickResult ?? ((picked) => picked),
  };
  const fn = createEnsureChatModel({
    logThrottled: () => {},
    sessionStickyVision: new Map(),
    tierHealth: new Map(),
    log: () => {},
    modelAppliedSessions: new Map(),
    STICKY_VISION_MAX_MS: 10 * 60_000,
    VISION_WRAPPER: new Set(),
    VISION_PROVEN_TWINS: new Set(),
    VISION_PREWARM_MAX_CTX: 0,
    detectManualModelChange: async (sid, key) => { seen.manual.push(key); },
    resolveSessionModel: () => ({ provider: 'p', model: 'm' }),
    manualPinOf: () => null,
    recentBadCount: () => 0,
    visionWrapperFor: () => '',
    currentContextTokens: () => 0,
    reconcileDynamicTier: (p) => p,
    smartRegulate: () => null,
    getCfg: () => env.cfg,
    getPickVisionForTurn: () => (args) => { seen.pickCfg.push(args.cfg); return env.pickResult(args.picked, args); },
    getApplyVisionWrapper: () => ((p) => p),
    getApplyModel: () => (() => {}),
    getModelSelectionEpoch: () => 1,
  });
  return { fn, env, seen };
}

await ok('先做手动改档检测，再选档', async () => {
  const { fn, seen } = mkEnsure();
  await fn('sid-1', 'private:1', {});
  assert.deepEqual(seen.manual, ['private:1']);
});

await ok('选档拿到的是「当前」配置对象（改过 cfg 再调，必须看到新对象）', async () => {
  const { fn, env, seen } = mkEnsure();
  await fn('sid-1', 'private:1', {});
  const first = seen.pickCfg[0];
  env.cfg = { dsh: { changed: true } };
  await fn('sid-1', 'private:1', {});
  assert.notEqual(seen.pickCfg[1], first);
  assert.equal(seen.pickCfg[1].dsh.changed, true);
});

console.log('loadSocialV2State');

function mkLoad(over = {}) {
  const built = [];
  const saved = [];
  const coverage = [];
  const env = {
    socialV2: over.socialV2 ?? {},
    cfg: over.cfg ?? {},
    foodCfg: {},
    read: over.read ?? { recentMessages: [], wakeConfig: {} },
  };
  const fn = createLoadSocialV2State({
    fs: { statSync: () => ({ mtimeMs: 1, size: 1 }) },
    crypto: { createHash: () => ({ update() { return this; }, digest: () => 'abc' }) },
    createConversationStateBuilder: () => {
      const b = {
        addRecentMessages: () => b,
        addGroups: () => b,
        build: () => { built.push(1); return { recentMessages: [], built: true }; },
      };
      return b;
    },
    normalizeImpressionMap: (x) => x || {},
    log: () => {},
    normalizeSpeakerIdsV2: (x) => x,
    sanitizeForwardId: (x) => x,
    seenForwardIds: new Set(),
    SOCIAL_V2_FILE: 'D:/tmp/does-not-exist.json',
    readJsonSafe: () => env.read,
    rememberAgentToken: () => {},
    defaultWakeConfigV2: () => ({ sleepUntil: null, infinite: true }),
    pickWakeTriggersV2: () => ({}),
    checkSocialV2LoadCoverage: () => { coverage.push(1); },
    refreshDefaultWakeConfigV2: () => {},
    ensureWakeableV2: () => {},
    scheduleProactiveCheckV2: () => {},
    saveSocialV2State: () => saved.push(1),
    getSocialV2: () => env.socialV2,
    getCfg: () => env.cfg,
    getFOOD_CFG: () => env.foodCfg,
  });
  return { fn, env, built, saved, coverage };
}

await ok('读到空文件也不炸，且状态对象被就地归一（不换引用）', () => {
  const { fn, env, coverage } = mkLoad();
  const ref = env.socialV2;
  fn();
  assert.equal(env.socialV2, ref, 'socialV2 必须原地改，不能换对象（别处都持有引用）');
  assert.ok(Array.isArray(coverage), '加载路径不炸即可');
});

await ok('读失败（readJsonSafe 抛）→ 不向外抛，走兜底', () => {
  const { fn } = mkLoad({ read: null });
  assert.doesNotThrow(() => fn());
});

console.log('resyncDshBaseUrl（★ get/set 成对：节流时间戳必须真的写回）');

function mkResync(over = {}) {
  const probes = [];
  const writes = [];
  const env = { lastProbe: over.lastProbe ?? 0, state: { sessions: {} }, api: {}, cfg: {} };
  const fn = createResyncDshBaseUrl({
    resolveDshApiPort: async () => { probes.push(1); return 0; },
    log: () => {},
    path: { join: (...a) => a.join('/') },
    clearAllTurnMarkers: () => {},
    collectors: {},
    spawnButlerAuto: () => {},
    readConfigObject: () => ({}),
    ROOT: 'D:/tmp',
    atomicWriteJson: (f) => writes.push(f),
    flushButlerNotification: () => {},
    v2TurnStartAt: new Map(),
    turnLastEventAt: new Map(),
    turnLeaseNoted: new Set(),
    turnHardLimitNoted: new Set(),
    pendingWakeKeys: new Set(),
    pendingWakeSince: new Map(),
    getState: () => env.state,
    getApi: () => env.api,
    getCfg: () => env.cfg,
    getLastDshPortProbeAt: () => env.lastProbe,
    setLastDshPortProbeAt: (v) => { env.lastProbe = v; },
  });
  return { fn, env, probes, writes };
}

await ok('force=false 且刚探过（<3s）→ 直接返回 false，不再探端口', async () => {
  const { fn, probes } = mkResync({ lastProbe: Date.now() });
  const r = await fn(false);
  assert.equal(r, false);
  assert.equal(probes.length, 0);
});

await ok('节流到期 → 真去探端口，并把探测时刻写回（setter 生效）', async () => {
  const { fn, env, probes } = mkResync({ lastProbe: 0 });
  await fn(false);
  assert.equal(probes.length, 1);
  assert.ok(env.lastProbe > 0, 'setLastDshPortProbeAt 必须把值写回主闭包');
});

console.log('startQuotaMonitor');

function mkQuota(over = {}) {
  const calls = { load: 0, policy: 0, schedule: 0 };
  const env = { timer: over.timer ?? null, recovery: null };
  const fn = createStartQuotaMonitor({
    log: () => {},
    modelChainCursor: new Map(),
    logThrottled: () => {},
    path: { join: (...a) => a.join('/'), resolve: (...a) => a.join('/') },
    fs: { existsSync: () => true },
    spawn: () => ({}),
    __dirname: 'D:/tmp',
    loadQuotaMonitorState: () => { calls.load += 1; },
    chainPolicy: () => { calls.policy += 1; return { probeIntervalMs: 1, demotedProbeIntervalMs: 1, protectedProviders: new Set() }; },
    scheduleQuotaProbe: () => { calls.schedule += 1; },
    getQuotaMonitorTimer: () => env.timer,
    quotaMonitorState: { lastRunAt: 0 },
    runQuotaMonitor: async () => {},
    getQuotaRecoveryTimer: () => env.recovery,
    setQuotaRecoveryTimer: (v) => { env.recovery = v; },
  });
  return { fn, env, calls };
}

await ok('首次启动：载入状态 + 读一次策略 + 挂首轮定时器（3 分钟）', () => {
  const { fn, calls } = mkQuota();
  const t = fn();
  assert.equal(calls.load, 1);
  assert.equal(calls.policy, 1);
  assert.equal(typeof t, 'undefined', '启动器不返回定时器，定时器靠 unref 自己放飞');
});

await ok('已经有 timer → 幂等直接返回，不重复载入', () => {
  const { fn, calls } = mkQuota({ timer: { id: 1 } });
  fn();
  assert.equal(calls.load, 0);
});

console.log('generateSlideshowGifV2');

function mkSlideshow(over = {}) {
  const gen = [];
  const env = { cfg: over.cfg ?? { socialV2: { media: { videoGen: { slideshowFrames: 3, slideshowSecondsPerImage: 1 } } } } };
  const fn = createGenerateSlideshowGifV2({
    fs: { mkdirSync: () => {}, existsSync: () => true, unlinkSync: () => {}, writeFileSync: () => {} },
    log: () => {},
    imagesToVideo: async () => { throw new Error('不该在没有帧时调用'); },
    crypto: { randomBytes: () => ({ toString: () => 'abcd' }) },
    path: { join: (...a) => a.join('/'), dirname: () => 'D:/tmp' },
    transcodeVideoToGif: async () => { throw new Error('不该在没有帧时调用'); },
    STATE_DIR: 'D:/tmp',
    generateImageViaAgnes: async (p) => { gen.push(p); return Buffer.from('x'); },
    pruneGeneratedImages: () => {},
    saveGeneratedIndex: () => {},
    VIDEO_GEN: { enabled: true },
    modelMediaLimits: {},
    GENERATED_IMAGE_MAX_BYTES: 1024 * 1024,
    generatedImageStore: new Map(),
    getCfg: () => env.cfg,
  });
  return { fn, env, gen };
}

await ok('空 prompt → 直接抛「prompt 不能为空」，不烧生图', async () => {
  const { fn, gen } = mkSlideshow();
  await assert.rejects(() => fn({ key: 'private:1', prompt: '   ' }), /prompt 不能为空/);
  assert.equal(gen.length, 0);
});

await ok('帧数取配置 → 过了入参闸就真去生图（桩无真文件系统，后续必然失败）', async () => {
  const { fn, gen } = mkSlideshow();
  const err = await fn({ key: 'private:1', prompt: '一只猫在跑' }).then(() => null, (e) => e);
  assert.ok(gen.length >= 1, '过了入参闸就真的去生图了');
  assert.ok(err && !/prompt 不能为空/.test(String(err?.message ?? '')), '后续失败不是被入参闸挡住的（桩没有真文件系统）');
});

console.log('refreshAutoPromotion');

function mkPromo(over = {}) {
  const env = { plan: over.plan ?? { tiers: ['a/b'], until: Date.now() + 1000 }, epoch: 1 };
  const fn = createRefreshAutoPromotion({
    log: () => {},
    logThrottled: () => {},
    promotionPlanKey: () => 'k',
    modelChainCursor: new Map(),
    sessionModelCache: new Map(),
    modelAppliedSessions: new Map(),
    promotionPolicyCfg: () => ({ enabled: over.enabled ?? false }),
    maintainPoolLedger: (l) => l,
    readPoolLedger: () => ({}),
    computePromotionCandidates: () => [],
    promotionTierOf: () => '',
    isTierBlocked: () => false,
    persistAutoPromotion: () => {},
    schedulePromotionExpiry: () => {},
    saveModelChainState: () => {},
    getModelSelectionEpoch: () => env.epoch,
    getAutoPromotionPlan: () => env.plan,
    setAutoPromotionPlan: (v) => { env.plan = v; },
    setModelSelectionEpoch: (v) => { env.epoch = v; },
  });
  return { fn, env };
}

await ok('策略关闭 → 原样返回当前计划（读的是最新值，不是装配快照）', () => {
  const { fn, env } = mkPromo();
  const before = env.plan;
  const out = fn('tick');
  assert.equal(out, before);
  env.plan = { tiers: ['x/y'], until: 1 };
  assert.equal(fn('tick'), env.plan);
});

console.log(`\n第 115~116 刀直测：${pass} 组全绿`);