/**
 * 从 audit-bridge-harness.mjs 的 bridgeHarness 里切出的段落（L774-L1081，308 行）。
 * 由 scripts/factory-inner.mjs 生成：块原文逐字搬运（函数体内缩进保持 2 格不变），
 * 依赖全部经 env 传入，本模块不 import 任何东西，保证只有一份来源。
 */
export async function buildHarnessContext(env) {
  const {
    FakeBot, absenceNote, affinity, affinityAxes, affinitySemantic, aiSentLib, api, appStateLib,
    artifactLib, autoMods, autoViewedImage, autonomousAttentionLib, autonomousClockLib, autonomousInterestLib, autonomousPermissionLib, autonomousRegressionLib,
    autonomousResourceLib, autonomousViewLib, balanceGuard, bridgePure, chainRateLimit, chatDayArchive, checkinDomains, checkinOrchestrator,
    checkinSchedule, closing, configSelfHeal, constitutionLib, contextLib, createTurnCollector, creditGuardian, creditTable,
    crypto, dailyDigest, deepSleepLib, desireLib, diaryAttributionCheck, diaryMaterialSampler, disposerRegistry, dispositionLib,
    doubaoCheckinSchedule, dshClient, dshRecall, dshWorldMemory, dumateCredits, egressGuardLib, emotionAppraisal, emotionDomain,
    emotionLib, emotionModulation, emotionPeople, emotionRead, emotionSemantic, execFile, experienceAutoreflect, experienceFeedback,
    experienceLib, expressionGuard, faceLib, fakeFetch, faultsLib, fileURLToPath, followupLib, foodBank,
    forward, fs, gatewayBodyError, globals, groupBudget, guideLib, historyCatchup, homeLife,
    http, identityEcho, identityGuard, identitySnapshotLib, imageDescribeConfig, impressionTrait, intimacyCurve, intimacyEmotion,
    keyHint, lateNoteLib, learningLib, lifeLineLib, localUsage, loomyConsoleCredit, markdown, mediaNormalize,
    memoryAffect, memoryCheckup, memoryConsolidateLib, memoryDomain, memoryForgetting, memoryTiers, messageAim, mindLib,
    modelPrices, msPool, offlineRollupLib, organicLib, os, ourMemory, outboundGuard, outboundShape,
    outgoingText, path, peerEmotionState, pendingTopicsLib, permissionLib, persona, piiShield, planShadow,
    presetPrompt, presleepGate, projcacheHide, promptTemplates, pureHelpers, qqModelView, quotaScopePolicy, quoteData,
    quoteMeta, raccoonUsage, recallArchive, relationStance, relationTiers, relationsGraph, relationshipDynamics, relationshipLib,
    repeatGuard, replyQuality, resolveNegativeBondStage, roast, roleCard, runtimeEventBridge, ruptureLib, safeFetch,
    sceneCards, sceneDiary, selfLib, selfSpontaneousLib, sensitive, sessionSummary, slang, slangArchive,
    slangSeed, sleepReflectLib, slideshowVideo, snowlumaConn, socialMediaDomain, soulAnchorLib, spawnCalls, stageMods,
    stateAcl, sticker, systemNotice, taste, textSplit, thoughtHarvestTmp, tierFamilyLib, tierQuality,
    timers, tokenLedger, tokenRenew, topicFreshness, ttsEdge, turnGate, unwrap, videoUnderstand,
    viewedImageMemory, visionConfig, visionPrompts, visionTierBackoff, visionWarm, vm, voiceAsr, voiceLib,
    wait, wakeCooldown, wakeScore, wakeSpeech, webContentGuard, zlib
  } = env;

  const context = vm.createContext({
    ...autoMods,
    ...stageMods,
    // 配置自愈由末尾那处统一钉成 no-op（前面若干整模块 spread 会再把它带回来）。
    // 2026-12-15：bridge.js 顶部是 `import yaml from 'js-yaml'`（default import，裸包名），
    // autoMods 只扫 `import { … } from './相对路径'`，扫不到它 —— 症状是走到 reset/账号概览
    // 这类会解析 credentials.yaml 的路径就 500「yaml is not defined」，看起来像 handler 坏了。
    yaml: (await import('js-yaml')).default,
    fs, os, path, http, zlib, fileURLToPath, URL, Buffer, AbortSignal, AbortController, console: { log() {}, error() {} },
    ...tokenRenew, // 2026-12-06 13:38 bridge.js 外部更新新增 import；整模块注入，再出新导出也不用逐个补
    ...bridgePure, // 2026-12-12 bridge.js 外移到 bridge-pure.js 的纯函数（getImageDimensions/decideSmartSwitch/SMART_REGULATE_DEFAULTS）
    fetch: fakeFetch,
    // 锁文件探测用（bridge.js 顶层的 consolePortInUse）；
    // 固定桩掉：测试不应该真去 netstat 宿主机。
    execFileSync: () => '',
    // process 桩要带 env：voice-core / bridge 会读 process.env.FFMPEG_PATH、FFPROBE_PATH 等。
    // 之前只给 pid/platform/kill/exit，导致 `process.env.FFMPEG_PATH` 直接抛 TypeError。
    // execPath 同理：backupTick 用 spawn(process.execPath, …)，桩里没有就 ERR_INVALID_ARG_TYPE（2026-12-06 补）。
    process: { pid: process.pid, platform: process.platform, execPath: process.execPath, kill: process.kill, env: {}, exit: (code) => { throw new Error('unexpected exit ' + code); } },
    // spawn 桩：bridge 里「到点自己起子进程」的分支（backupTick → scripts/backup.mjs）
    // 在沙箱里不能真发车——会写真实 backups/ 并留定时器。只记一笔参数，给个哑子进程。
    spawn: (...args) => {
      spawnCalls.push(args);
      const noop = () => {};
      return { on: noop, once: noop, off: noop, unref: noop, kill: noop, stdout: { on: noop }, stderr: { on: noop }, stdin: { on: noop, end: noop, write: noop } };
    },
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timers.add(timer); return timer; },
    clearTimeout, setInterval: () => ({ unref() {} }), clearInterval: () => {},
    // 2026-12-15：vm 里没有 Node 的这几个全局，走到「reset 后清理队列 / stopSessionWork 兜底」
    // 之类路径就 500「setImmediate is not defined」。它们是标准全局、无副作用，直接给。
    setImmediate, clearImmediate, queueMicrotask,
    NodeApiClient: class { constructor() { return api; } },
    // face 段 helper：bridge 的 buildSdkOutSegments 会把 [[face:微笑]] 转成 face(id)。
    SnowLumaWebSocketClient: FakeBot, text: (s) => s, face: (id) => ({ type: 'face', data: { id } }),
    discoverDshLaunchToken: () => '', unwrap, createTurnCollector,
    ...markdown, ...sensitive, ...wait, ...safeFetch, ...forward, ...slang, ...sticker, ...faceLib,
    ...modelPrices, ...tokenLedger, ...tierQuality, ...groupBudget, ...voiceLib, ...stateAcl, ...presetPrompt, ...roast, ...affinityAxes, ...relationshipLib, ...relationTiers, ...relationshipDynamics,
    ...foodBank, ...memoryForgetting, ...memoryAffect, ...thoughtHarvestTmp, ...balanceGuard, ...presleepGate, ...wakeSpeech, ...wakeCooldown, ...roleCard, ...affinity, ...closing, ...persona, ...intimacyEmotion,
    ...contextLib, ...relationStance, ...intimacyCurve, ...emotionRead, ...emotionModulation, ...peerEmotionState, ...sceneCards, ...relationsGraph,
    // 2026-11-28：场景日记三本 + 出站文本清洗 + 经验自动反刍 + 身份快照。
    // bridge 用别名导入（SCENES as DIARY_SCENES / sceneOfKey as diarySceneOfKey 等），
    // 自检按导入名比对，别名必须单列。projectPeerEmotion 同理是 projectState 的别名。
    ...sceneDiary, ...chatDayArchive, ...outgoingText, ...experienceAutoreflect, ...sleepReflectLib, ...tierFamilyLib, ...memoryConsolidateLib, ...offlineRollupLib, ...autonomousViewLib, ...autonomousResourceLib, ...autonomousRegressionLib, ...identitySnapshotLib, ...soulAnchorLib,
    ...diaryAttributionCheck, ...diaryMaterialSampler,
    ...raccoonUsage, ...creditGuardian, ...loomyConsoleCredit,
    // bridge.js 用别名导入这两个（自检按导入名核对，原名 spread 不够）。
    loomyCreditRowsForConsole: loomyConsoleCredit.loomyCreditRows,
    loomyTodayLocal: loomyConsoleCredit.todayLocal,
    // 搭子实时积分：纯函数直连；读盘入口桩成 null（白盒不碰 ~/.dsh 生产 state）。
    ...dumateCredits,
    readDumateCredits: () => null,
    // 视频合成 + 天翼签到调度（2026-12-02/03 bridge 新增 import）：整包展开，符号名对齐 bridge.js 的具名导入。
    ...slideshowVideo, ...checkinSchedule,
    // 豆包签到调度的 8 个别名（自检按 bridge.js 的导入名核对，原名 spread 不够）
    DOUBAO_BOOT_DELAY_MS: doubaoCheckinSchedule.BOOT_DELAY_MS,
    DOUBAO_PATROL_MS: doubaoCheckinSchedule.PATROL_MS,
    doubaoDecide: doubaoCheckinSchedule.decide,
    doubaoClassifyFailure: doubaoCheckinSchedule.classifyFailure,
    doubaoMsUntilNextDailyWindow: doubaoCheckinSchedule.msUntilNextDailyWindow,
    doubaoStampSaysDone: doubaoCheckinSchedule.stampSaysDone,
    doubaoUtc8DayKey: doubaoCheckinSchedule.utc8DayKey,
    doubaoIsVisitBlocked: doubaoCheckinSchedule.isVisitBlocked,
    // 链条频率闸的 6 个别名（自检按 bridge.js 导入名核对）
    createRateLimiter: chainRateLimit.createChainRateLimiter,
    rateLimitFrom: chainRateLimit.rpmLimitFrom,
    tierRpmLimit: chainRateLimit.tierRpmLimit,
    providerRpmLimit: chainRateLimit.providerRpmLimit,
    rateWindowCount: chainRateLimit.windowCount,
    rateWindowAllows: chainRateLimit.windowAllows,
    // 日记归属闸门的别名（bridge.js 用 as 导入，自检按别名核对，原名 spread 不够）
    checkDiaryQuotes: diaryAttributionCheck.checkDiaryAttribution,
    formatDiaryAttrReport: diaryAttributionCheck.formatAttributionReport,
    rejectDiaryAttr: diaryAttributionCheck.formatWriteRejection,
    DIARY_SCENES: sceneDiary.SCENES,
    diarySceneOfKey: sceneDiary.sceneOfKey,
    diarySceneLabel: sceneDiary.sceneLabel,
    // bridge.js 用别名导入 scene-diary 的 todaySH 和 chat-day-archive 的整套函数，
    // 自检按导入名比对，别名必须单列（2026-11-29 补，之前这套 harness 直接拒绝运行）。
    diaryTodaySH: sceneDiary.todaySH,
    noteDayMessage: chatDayArchive.noteMessage,
    buildDayTimeline: chatDayArchive.buildTimeline,
    listDayKeys: chatDayArchive.listKeys,
    readChatDay: chatDayArchive.readDay,
    pruneChatDays: chatDayArchive.pruneOldDays,
    chatDayOf: chatDayArchive.dayOf,
    projectPeerEmotion: peerEmotionState.projectState,
    ...wakeScore, ...pendingTopicsLib, ...expressionGuard, ...organicLib, ...ruptureLib, ...slangSeed, ...followupLib,
    ...quotaScopePolicy,
    ...creditTable, ...localUsage,
    // bridge 用别名导入（as），assertBridgeImportsInjected 按符号名核对，故补别名键。
    resolveQuotaScopePolicy: quotaScopePolicy.resolveQuarantineScope,
    isRateOnly: quotaScopePolicy.isRateOnlyFailure,
    // 2026-12-01：bridge 顶层的对人画像层（person-model-lib）4 个具名导入。
    // 真实 loadProfile/saveProfile 会读写 ~/.dsh/worlds/*/person 里的真文件——回归不该碰真数据，
    // 而且这几条用例测的是模型链/情绪，跟画像无关。用桩：空画像 + 恒等衰减 + 不渲染。
    loadPersonProfile: (qq) => ({ qq: String(qq || ''), name: '', stable: [], recent: [], updatedAt: 0 }),
    renderPersonPrompt: () => '',
    decayPersonStable: (profile) => profile,
    prunePersonRecent: (profile) => profile,
    // 2026-11-29：bridge 已 import owner-todo 的 ownerTodoView / sweepOwnerTodo，但 harness 只 import 未注入，
    // 自检在 setup 阶段把 21 条用例整片拦下。用不落盘的桩：回归不该读写真实 state/owner-todo.json。
    ownerTodoView: () => ({ items: [], updatedAt: 0 }),
    sweepOwnerTodo: () => 0,
    // bridge 里是 `FOLLOWUP_DEFAULTS as FOLLOWUP_DEFAULTS_V`，spread 只给原名，别名要单列。
    FOLLOWUP_DEFAULTS_V: followupLib.FOLLOWUP_DEFAULTS,
    RL_ROAST_TARGET_WORDS: roast.ROAST_TARGET_WORDS,
    RL_ROAST_TARGET_RE: roast.ROAST_TARGET_RE,
    resolveSemanticConfig: affinitySemantic.resolveSemanticConfig,
    // 2026-11-26：bridge 顶层具名导入 createAffinityShadow（影子语义判定）。
    // 影子模块只在 enabled 时才会真调用外部接口；harness 里用桩，避免测试时打网络。
    createAffinityShadow: () => ({ config: {}, judgeMessage: async () => {}, stats: () => ({ enabled: false, labels: {}, samples: [] }), saveCounter: () => {} }),
    // bridge.js 用别名导入（SCENES as WAKE_SCENES / SCORE_DEFAULTS as WAKE_SCORE_DEFAULTS），
    // harness 的自检按**导入名**比对，spread 只带原名字，所以别名要显式补一遍。
    WAKE_SCENES: wakeScore.SCENES,
    WAKE_SCORE_DEFAULTS: wakeScore.SCORE_DEFAULTS,
    // 待续话题的两个 IO 函数换成桩：harness 不碰真实 state/（读会拿到本机数据、
    // 写会污染真表），纯判定部分由 test-wake-score.mjs 直接测源码。
    loadPendingTopics: () => [],
    savePendingTopics: () => true,
    // 破裂-修复弧（2026-11-20）：三个函数都读写 state/rupture.json，harness 里换桩。
    // isSoftSignal 是纯正则、保留真实实现（白盒测试要能验「这句算不算台阶」）。
    // 真行为由 test-expression-guard.mjs 用临时目录测（含「重复记录不续期」）。
    noteRupture: () => ({ until: 0, created: false }),
    readRupture: () => null,
    clearRupture: () => false,
    // 收件箱（2026-11-20）：bridge 用别名导入（listItems as listOwnerTodo 等）。
    // 这三个有真实读写（state/owner-todo.json + 文件锁），harness 里换成桩：
    // 白盒测试不该碰真表，真行为由 test-owner-todo.mjs 用临时目录测（含 8 进程并发）。
    listOwnerTodo: () => ({ open: [], done: [] }),
    markOwnerTodoDone: () => { throw new Error('harness：收件箱写操作走后端 API，不在白盒沙箱里跑'); },
    reopenOwnerTodo: () => { throw new Error('harness：收件箱写操作走后端 API，不在白盒沙箱里跑'); },
    // bridge.js 用别名导入：buildEmotionReadLine as buildLocalEmotionReadLine（2026-11-19 补注入）
    buildLocalEmotionReadLine: emotionRead.buildEmotionReadLine,
    // 余温账本同样用别名导入：decay as peerDecay / rise as peerRise（2026-11-19 补注入）
    peerDecay: peerEmotionState.decay,
    peerRise: peerEmotionState.rise,
    // 以下模块是 bridge.js 后来新增的 import。漏注入会让 vm harness 抛
    // ReferenceError（如 createTasteStore is not defined），表现为"机制有 bug"的
    // 假红灯 —— 2026-10-27 教训：改 bridge 的新 import 必须同时改 harness。
    ...taste, ...ttsEdge, ...snowlumaConn, ...qqModelView, ...dshWorldMemory, ...memoryTiers, ...dshRecall, ...dailyDigest, ...homeLife, ...voiceAsr,
    // 性情 / 本事 / 人生线（2026-11-21）：三个 lib 的 25 个具名 import，bridge 顶层直接用。
    // 两个 lib 都导出 KINDS，bridge.js 不引用这个名字，后者覆盖前者无影响。
    ...dispositionLib, ...learningLib, ...lifeLineLib,
    ...recallArchive,
    ...emotionLib, ...emotionPeople, ...mindLib, ...repeatGuard, ...systemNotice, ...aiSentLib, ...replyQuality, ...outboundGuard, ...messageAim,
...selfLib, ...selfSpontaneousLib, ...experienceFeedback, ...egressGuardLib, ...desireLib, ...permissionLib,
    ...artifactLib,
    // 2026-12-09：自主时钟 / 注意力（pushEvent 在 bridge 里别名为 pushAutonomousEvent）。
    ...autonomousClockLib, ...autonomousAttentionLib,
    pushAutonomousEvent: autonomousClockLib.pushEvent,
    // bridge 用 `decide as decidePermission` 这类别名导入，namespace spread 只有原名，
    // 自检认的是本地别名，所以这里按别名显式挂上。
    decidePermission: autonomousPermissionLib.decide,
    readPermissionQueue: autonomousPermissionLib.readQueue,
    readPermissionNotify: autonomousPermissionLib.readNotify,
    clearPermissionNotify: autonomousPermissionLib.clearNotify,
    permissionNotifyPath: autonomousPermissionLib.notifyPath,
    ...keyHint,
    ...videoUnderstand,
    ...deepSleepLib, ...emotionAppraisal, ...emotionSemantic, ...webContentGuard,
    // OneBot 提供商抽象层（2026-11-10 bridge 新增）：不加载真模块（会拉起 @snowluma/sdk），
    // 用 FakeBot 满足 bridge 的 bot.onXxx / connect / 查询方法，main() 才能跑完初始化。
    SUPPORTED_PROVIDERS: ['snowluma', 'generic'],
    resolveProvider: () => 'snowluma',
    resolveOneBotAuth: () => null,
    createOneBotClient: () => new FakeBot(),
    ...experienceLib, ...constitutionLib, ...historyCatchup, ...ourMemory, ...sessionSummary, ...slangArchive,
    // 运行态事件入口：bridge 里用别名 noteRuntimeVenue import，须显式注入该别名。
    ...runtimeEventBridge, noteRuntimeVenue: runtimeEventBridge.noteVenue,
    // projcache 投影隐藏（bridge.js 用别名 as 导入，自检核对别名）：纯判定+常量直连，
    // 执行器桩成 noop（真实现会 move ~/.dsh 生产文件，白盒不碰真实家目录）。
    shouldHideSessionProjection: projcacheHide.shouldHideProjection,
    HOME_SESSION_SID: projcacheHide.HOME_SESSION_ID,
    hideSessionProjection: (sid) => ({ moved: false, sid, reason: 'harness-stub' }),
    // dsh-client 只取这一个：整包 spread 会用它自己的 discoverDshLaunchToken 覆盖上面的桩。
    resolveDshApiPort: dshClient.resolveDshApiPort, execFile,
    // 2026-12-16：这里原有一份真 spawn，与上面的 spawn 桩重复（no-dupe-keys），且会让沙箱里真发车。
    // 保留桩语义：spawn 只记账、返回哑子进程。
    ...configSelfHeal,
    ...guideLib,
    ...quoteMeta,
    ...autonomousInterestLib,
    // 2026-12-11 bridge 新增 import：话题新鲜度纯函数直连；语义召回用桩不碰 embedding API。
    ...topicFreshness,
    semanticRecall: async () => [],
    syncItemVectors: async () => ({ scanned: 0, embedded: 0, skipped: 0 }),
    ...memoryCheckup,
    // 魔搭号池（2026-11-26 bridge 新增具名 import）：空池 + noop，避免 vm 审计读真实
    // state/ms-pool.json 或往 ~/.dsh 落盘；classifyFailure 是纯函数，直连保持与线上同口径。
    msPickKeys: () => [],
    msReport: () => {},
    msClassifyFailure: msPool.classifyFailure,
    // 2026-11-10：bridge.js 新增具名 import { webSearch } from './web-search.js'。
    // 自检要求这个名字必须在 context 里；同时桩掉避免 vm 测试真去联网搜索。
    webSearch: async () => ({ results: [] }),
    // 情绪库在 vm 审计里**必须桩掉**：真实的 createPeopleEmotion 会在临时目录建
    // SQLite 文件，Windows 下测试收尾 rimraf 时句柄没关就 EBUSY（errno -4082），
    // 表现为「测试崩了」而不是「断言失败」。情绪逻辑本身由 test-emotion-*.mjs 覆盖，
    // 这里只保证桥接能跑；emotionLine 返回空串会让 buildEmotionLine 回落到旧账本，
    // 与接线前行为一致，不改变审计断言的前提。
    // 旧账本迁 SQLite（2026-11-23）：vm 审计里返回不可用 db，让 bridge.js 走
    // 「backend=null → emotionStore 仍读写原 JSON 文件」的降级路径，与接线前一致。
    // 迁移本身由 scripts/test-emotion-ledger-migration.mjs 离线覆盖。
    createLegacyEmotionDb: () => ({
      available: false,
      allLegacyKeys: () => [],
      loadLegacy: () => null,
      saveLegacy: () => false,
      close: () => {}
    }),
    createPeopleEmotion: () => ({
      available: false,
      recordInbound: () => ({ events: [], applied: [], crossed: [], tiers: {}, person: null, mood: null }),
      emotionLine: () => '',
      reluctance: () => ({ reluctant: false, level: 0, reason: '', causes: [] }),
      snapshot: () => null,
      selfQuery: () => ({ events: [] }),
      close: () => {}
    }),
    createAxisSelfEval: () => ({
      config: { enabled: false },
      judgeMessage: async () => ({ skipped: 'harness-stub' }),
      stats: () => null
    }),
    // 跳级验证器（2026-11-26）：真跑会去调百炼，vm 审计里桩掉——
    // 这里只要桥接能跑通，验证链本身由 test-relationship-dynamics.mjs 覆盖。
    createTierVerifier: () => ({
      config: { enabled: false },
      maybeVerify: async () => ({ skipped: 'harness-stub' }),
      snapshot: () => null
    }),
    // 心念层同理桩掉（2026-11-09）：真实 store 会往 state/ 写 mind.json，
    // vm 审计不需要这份落盘，也不该让测试留下状态。buildLine 返回空串 =
    // 这一层不注入，与接线前行为完全一致，不改变任何审计断言的前提。
    createMindStore: () => ({
      observe: () => null,
      snapshot: () => ({ thoughts: [], curiosity: 0, wantsToAsk: false, dueConcerns: [] }),
      buildLine: () => '',
      noteAsked: () => ({ curiosity: 0, asksToday: 0 }),
      resolveConcern: () => 0,
      decay: () => null,
      raw: () => ({ version: 1, conversations: {} }),
      flush: () => {},
      inspect: () => ({ thoughts: [], curiosity: 0, wantsToAsk: false, concerns: [], line: '' })
    }),
    // 基调阶段 store（2026-12-05 bridge 新增 createBondStageStore 具名 import）：
    // 真实 store 会往 state/bond-stage.json 写盘；vm 审计里桩成中性阶段。
    // evaluate 回 key:'none' 表示「未起步」，与接线前无阶段行的行为一致，不动任何审计前提。
    createBondStageStore: () => ({
      evaluate: () => ({ key: 'none', since: 0 }),
      snapshot: () => []
    }),
    resolveNegativeBondStage, // 纯函数，直连真实现（另一路任务 22:12 漏注入，本轮顺手补齐）
    // 记忆库镜像（2026-11-18 bridge 新增 `lib-memory-store` 具名 import）：真实
    // openStore 会在 state/ 建 SQLite 文件，Windows 下测试收尾删临时目录会 EBUSY；
    // 这条路径本身是 fail-open（摘要写盘失败不影响摘要），所以桩成空对象 + noop。
    memOpenStore: () => ({}),
    memAppendEvent: () => undefined,
    // 桥接的出图出口会调归一化（体积/动图抽帧）：VM 里必须能拿到这几个函数。
    normalizeImageForModel: mediaNormalize.normalizeImageForModel,
    sniffImage: mediaNormalize.sniffImage,
    planNormalization: mediaNormalize.planNormalization,
    planAnimation: mediaNormalize.planAnimation,
    // 动图 → video_url 通道（转小 MP4 / 原样直传）。不注入的话 VM 里 toModelVideo 是
    // undefined，toModelMedia 的动图分支会抛 ReferenceError，整条出图链路挂掉。
    toModelVideo: mediaNormalize.toModelVideo,
    // MP4 → GIF（画动图的落地步）。同上，bridge.js 里 generateVideoGifV2 直接调它。
    transcodeVideoToGif: mediaNormalize.transcodeVideoToGif,
    // ACL 收紧会 spawn icacls 去改**真实**文件系统；测试不该做这件事（同理见下面的
    // cleanupTemp / processAudioVolume 桩）。桩成成功，让 hardenStateDirAcl 走正常分支。
    hardenDir: () => ({ ok: true, detail: 'stub' }),
    // 音量靠 ffmpeg；测试环境不该真跑 ffmpeg（也不该在沙箱里 spawn）。
    // 默认桩成"按倍数记账但不转码"，调用方可用 globals 覆盖来断言真实行为。
    processAudioVolume: async (file, { volume = 1, normalize = false, loudness = 'normal' } = {}) => {
      const v = Number(volume);
      const changed = normalize === true || Math.abs(v - 1) > 1e-9;
      return {
        path: changed ? `${file}.vol` : file,
        converted: changed,
        applied: changed,
        volume: normalize ? 1 : v,
        loudness: normalize ? -16 : null,
        mode: normalize ? 'loudnorm' : (changed ? 'volume' : 'original'),
        detail: normalize ? `智能音量（响度归一 ${loudness === 'loud' ? -13 : loudness === 'quiet' ? -20 : -16} LUFS）`
          : (changed ? `音量 ${Math.round(v * 100)}%` : '原始音量')
      };
    },
    cleanupTemp: () => {},
    // 管家触发函数会 spawn butler 子进程（写真实 state/、覆盖最新报告），沙箱里必须桩掉。
    // 只桩行为、不能删名字：assertBridgeImportsInjected 要求 bridge.js 的每个 import 名
    // 都在 context 里，否则整套 harness 用例会拒绝运行（2026-11-11 新增触发点后踩到过）。
    spawnButlerAuto: () => ({ spawned: false, reason: 'harness-stub' }),
    ...piiShield,
    // 2026-12-11 补齐：assertBridgeImportsInjected 长期红着（30 个名字漏注入），
    // 意味着 test-voice.mjs 里所有走 harness 的用例根本没执行过——"测试存在但从来没跑通"。
    // 这里按 2026-12-06 的结论办：**整模块 spread**，别逐个补名字。
    ...textSplit, ...disposerRegistry, ...faultsLib, ...quoteData, ...turnGate, ...outboundShape,
    ...identityGuard, ...lateNoteLib, ...absenceNote, ...identityEcho, ...planShadow, ...pureHelpers,
    ...checkinOrchestrator, ...checkinDomains, ...promptTemplates, ...viewedImageMemory, ...autoViewedImage,
    ...memoryDomain, ...impressionTrait, ...visionTierBackoff, ...visionConfig, ...imageDescribeConfig, ...visionPrompts, ...visionWarm,
    warmModelScopeVisionImpl: visionWarm.warmModelScopeVision,
    ...gatewayBodyError, ...socialMediaDomain, ...emotionDomain, ...appStateLib,
    ...globals,
    // 末尾再钉一次：node:crypto（前面若干整模块 spread 带着 webcrypto 版的 crypto，
    // 会把前面注入的 node:crypto 盖掉，症状是 resync 落盘 `crypto.randomBytes is not a function`）
    crypto,
    selfHealConfig: () => {},
  });

  return context;
}
