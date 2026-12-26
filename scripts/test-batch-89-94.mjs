// test-batch-89-94.mjs —— 第 89~94 刀整函数搬出的直测（一批一份，样板复用）
//   89 generateVideoGifViaModal / 90 onebotSend / 91 summarizeAndPurgeSlangSessions
//   92 scheduleProactiveCheckV2 / 93 pickVisionTier / 94 persistMemeBuffer
// 重点不是覆盖率，是把「搬出去以后守卫还在不在」钉住：入参校验、额度闸、模式闸、体积闸。
import { createGenerateVideoGifViaModal } from '../src/bridge-video-gif-modal.js';
import { createOnebotSend } from '../src/bridge-onebot-send.js';
import { createSummarizeAndPurgeSlangSessions } from '../src/bridge-slang-session-purge.js';
import { createScheduleProactiveCheckV2 } from '../src/bridge-proactive-check.js';
import { createPickVisionTier } from '../src/bridge-vision-tier-picker.js';
import { createPersistMemeBuffer } from '../src/bridge-meme-persist.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };
const boom = async (p) => p.then(() => null, (e) => e);

// ───────── 89 generateVideoGifViaModal ─────────
{
  const mk = (over = {}) => createGenerateVideoGifViaModal({
    log: () => {},
    transcodeVideoToGif: async () => ({ ok: false, error: 'x' }),
    readModalVideoConfig: () => ({ endpoint: 'http://x', quota: 10 }),
    modalQuotaState: () => ({ used: 1, limit: 10, remaining: 9 }),
    bumpModalUsage: () => {},
    pruneGeneratedImages: () => {},
    saveGeneratedIndex: () => {},
    VIDEO_GEN: {},
    modelMediaLimits: {},
    generatedImageStore: {},
    STATE_DIR: 'D:/tmp',
    ...over,
  });

  okA((await boom(mk()({ key: 'k', prompt: '  ' }))).message.includes('prompt 不能为空'), 'Modal: 空 prompt 先抛');
  okA((await boom(mk({ readModalVideoConfig: () => null })({ key: 'k', prompt: '猫' }))).message.includes('未配置'), 'Modal: 没配置先抛');
  okA((await boom(mk({ modalQuotaState: () => ({ used: 10, limit: 10, remaining: 0 }) })({ key: 'k', prompt: '猫' }))).message.includes('额度已用完'), 'Modal: 额度用完先抛');
}

// ───────── 90 onebotSend ─────────
{
  const mk = (over = {}) => createOnebotSend({
    log: () => {},
    guardEgress: () => ({ blocked: false }),
    describeHits: () => '',
    splitFaceText: (t) => [t],
    getFaceTable: () => ({}),
    stripUnknownFaceTags: (t) => t,
    buildFaceSegmentData: () => ({}),
    escapeCqText: (t) => t,
    muteStatusText: () => '',
    openRecallWindow: () => {},
    assertGroupSpeakable: async () => {},
    ensureFaceTableReadySync: () => {},
    refreshGroupMuteV2: async () => {},
    cfg: {},
    FACE_MAX_PER_MSG: 10,
    FACE_SUPER_MODE: false,
    KNOWN_AGENT_TOKENS: [],
    STATE_DIR: 'D:/tmp',
    ...over,
  });

  // 群禁言预检失败 → 直接抛，不往下发
  {
    const f = mk({ assertGroupSpeakable: async () => { throw new Error('群已禁言到 21:00'); } });
    const e = await boom(f('group', '1', 'hi'));
    okA(e && e.message.includes('禁言'), 'onebotSend: 禁言预检失败直接抛');
  }

  // 非法 replyToMessageId → 抛（消息 id 可能为负数，但不许是字母）
  {
    const f = mk();
    const e = await boom(f('group', '1', 'hi', 'abc'));
    okA(e && e.message.includes('必须是非零整数'), 'onebotSend: 非法 replyId 抛');
  }

  // 出口闸拦下 → 抛，不真发
  {
    const f = mk({ guardEgress: () => ({ blocked: true, hits: [{ rule: 'token' }] }) });
    const e = await boom(f('group', '1', 'hi'));
    okA(e instanceof Error, 'onebotSend: 出口闸拦下必须抛错（不能静默发出去）');
  }
}

// ───────── 91 summarizeAndPurgeSlangSessions ─────────
{
  const mk = (over = {}) => createSummarizeAndPurgeSlangSessions({
    listDshSessionDirs: () => [],
    summarizeSessionRecord: async () => ({ ok: true }),
    appendJsonLine: () => {},
    lastJsonLineMatches: () => false,
    log: () => {},
    locateSlangSessionFile: () => null,
    readArchivedSessionIds: () => new Set(),
    withTimeout: async (p) => p,
    DSH_CONTROL_TIMEOUT_MS: 1000,
    buildSlangMeaningMap: () => ({}),
    SLANG_SUMMARY_FILE: 'D:/tmp/none-1.json',
    SLANG_PURGE_MANIFEST: 'D:/tmp/none-2.json',
    api: {},
    state: { sessions: {} },
    SLANG_SESSION_FILE: 'D:/tmp/none-3.json',
    STATE_DIR: 'D:/tmp',
    ...over,
  });

  // 没有任何会话目录：返回统计结构而不是抛
  {
    const r = await mk()({});
    okA(r && typeof r === 'object', '俚语清理: 空目录也返回结果对象');
    okA(r.apply === false || r.applied === false || r.dryRun === true || typeof r.scanned === 'number',
      '俚语清理: 返回里带「试跑/扫描数」这类可判定字段');
  }

  // apply=false 时不得调用 summarizeSessionRecord（试跑不能产生摘要副作用）
  {
    let called = 0;
    const r = await mk({ summarizeSessionRecord: async () => { called += 1; return {}; } })({ apply: false });
    okA(r && called === 0, '俚语清理: 试跑不产生摘要副作用');
  }
}

// ───────── 92 scheduleProactiveCheckV2 ─────────
{
  const realSetTimeout = globalThis.setTimeout;
  const mk = (over = {}) => {
    const st = { proactiveTimer: null };
    const deps = {
      isDeepSleep: () => false,
      lastPeerMessageAtV2: () => 0,
      log: () => {},
      wakeThrottle: () => false,
      resolveAffinityConfig: () => ({}),
      proactiveHasReasonV2: () => true,
      logThrottled: () => {},
      isSessionAllowedInCurrentMode: () => true,
      getSocialV2State: () => st,
      ensureWakeableV2: () => true,
      groupBudgetOf: () => ({ left: 3 }),
      harvestIntoStateV2: () => {},
      smoothIntimacyV2: () => 0,
      intimacyDetailOfV2: () => ({}),
      isConversationBusyV2: () => false,
      emotionProactiveFactorV2: () => 1,
      kickMindWebSearch: () => {},
      sendWakePromptV2: async () => {},
      cfg: { socialV2: { proactive: { enabled: true } } },
      socialV2: { paused: false },
      currentMode: 'reserved2',
      affinityStore: {},
      ...over,
    };
    return { fn: createScheduleProactiveCheckV2(deps), st };
  };

  // 关掉主动 → 不排定时器
  {
    let armed = 0;
    globalThis.setTimeout = (fn, ms) => { armed += 1; return { unref() {} }; };
    try {
      const { fn } = mk({ cfg: { socialV2: { proactive: { enabled: false } } } });
      fn('private:1');
      okA(armed === 0, '主动检查: 开关关掉不排定时器');
    } finally { globalThis.setTimeout = realSetTimeout; }
  }

  // 暂停 / 非 reserved2 → 不排
  {
    let armed = 0;
    globalThis.setTimeout = () => { armed += 1; return { unref() {} }; };
    try {
      mk({ socialV2: { paused: true } }).fn('private:1');
      mk({ currentMode: 'chat' }).fn('private:1');
      okA(armed === 0, '主动检查: 暂停或非二代模式不排定时器');
    } finally { globalThis.setTimeout = realSetTimeout; }
  }

  // 已有定时器 → 不重复排
  {
    let armed = 0;
    globalThis.setTimeout = () => { armed += 1; return { unref() {} }; };
    try {
      const { fn, st } = mk();
      st.proactiveTimer = { existing: true };
      fn('private:1');
      okA(armed === 0, '主动检查: 已有定时器不重复排');
    } finally { globalThis.setTimeout = realSetTimeout; }
  }

  // 正常 → 排一个，且间隔落在 [min,max] 内
  {
    let ms = 0;
    globalThis.setTimeout = (fn, d) => { ms = d; return { unref() {} }; };
    try {
      const { fn, st } = mk();
      fn('private:1');
      okA(st.proactiveTimer != null, '主动检查: 正常情况排上定时器');
      okA(ms >= 30 * 60 * 1000 && ms <= 90 * 60 * 1000, '主动检查: 间隔落在 30~90 分钟');
    } finally { globalThis.setTimeout = realSetTimeout; }
  }
}

// ───────── 93 pickVisionTier ─────────
{
  const mk = (over = {}) => createPickVisionTier({
    resolveModelChain: () => [],
    isTierBlocked: () => false,
    recentBadCount: () => 0,
    tierProbe: () => null,
    visionProviderExcluded: () => false,
    visionTierPaidAllowed: () => true,
    modelSeesImages: () => true,
    visionTierFitsContext: () => true,
    visionWrapperFor: () => null,
    catalogDeclaresImage: () => true,
    currentContextTokens: () => 100,
    modelWindowOf: () => 100000,
    cfg: {},
    VISION_BLIND_TIERS: new Set(),
    VISION_PROVEN_TWINS: new Set(),
    IMAGE_DESCRIBE: { visionCapable: [] },
    tierHealth: new Map(),
    logThrottled: () => {},
    kindOfKey: () => 'private',
    REASONING_EFFORT_DEFAULT: 'low',
    ...over,
  });

  // 空链 → 没有可选的档，返回假值而不是抛
  okA(!mk()('private:1'), '视觉档: 空链返回假值');

  // 链里唯一档被判定为盲档（provider 排除）→ 也不该选它
  const pick = mk({
    resolveModelChain: () => [{ provider: 'blind', model: 'm' }],
    visionProviderExcluded: () => true,
  });
  okA(!pick('private:1'), '视觉档: 被排除的 provider 不选');

  // resolveModelChain 抛错 → 按空链处理，不向上炸
  const throwPick = mk({ resolveModelChain: () => { throw new Error('chain boom'); } });
  okA(!throwPick('private:1'), '视觉档: 取链异常按空链处理');
}

// ───────── 94 persistMemeBuffer ─────────
{
  const mk = (over = {}) => createPersistMemeBuffer({
    memeExtForMime: () => 'png',
    mimeFromBuffer: () => 'image/png',
    log: () => {},
    readJsonSafe: () => ({}),
    MEME_ROOT: 'D:/tmp/meme-root',
    ROOT: 'D:/tmp',
    appendActivity: () => {},
    memeCollectCfg: () => ({ maxBytes: 1024 }),
    loadMemeIndex: () => ({ items: [] }),
    memePublicView: (x) => x,
    sanitizeMemeSlug: (s) => String(s || '').replace(/[^\w-]/g, ''),
    getMemeRootReal: () => 'D:/tmp/meme-root',
    appendMemeToIndex: () => {},
    touchCollectedManifest: () => {},
    scheduleMemeIndexRebuild: () => {},
    cfg: {},
    MEME_COLLECT_STATE_FILE: 'D:/tmp/none-meme.json',
    COLLECTED_MEME_PACK: {},
    ...over,
  });

  okA((await boom(mk()('private:1', { buffer: Buffer.alloc(0) }))).message.includes('图片内容为空'), '表情落盘: 空 buffer 抛');
  const big = await boom(mk()('private:1', { buffer: Buffer.alloc(2048) }));
  okA(big && big.message.includes('超过'), '表情落盘: 超体积抛（并说清收进来也发不出去）');
}

console.log(`✓ ${n} 条断言全部通过`);