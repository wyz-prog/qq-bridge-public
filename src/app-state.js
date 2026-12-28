// C-3 显式状态容器（第一批，2026-12-10）：把 main() 顶层散落的对象型状态按域收口。
//
// 设计边界：
//   · 只收 const 声明、引用恒定的 Map / Set / Array —— 调用点继续用原变量名
//     （`const X = APP_STATE.domain.field` 取同一对象引用），读写语义零变化。
//   · let 标量（如 slangEntries / stickerEntries 会被整体重新赋值）不收，
//     否则解构后赋值不同步，是另一个静默失效坑。
//   · 域即语义边界：后续外移函数只需注入对应域对象，不再逐个注入十几个缓存变量。
export function createAppState() {
  const delivery = {
    noticeSeen: new Map(),      // 投递未见到的到达提示去重（会话+文本 5 分钟）
    fileSendTimes: new Map(),   // 文件发送限频（与语音分账，不能共用计数器）
    voiceSendTimes: new Map(),
  };
  const slang = {
    windows: new Map(),          // key -> [{sender,text,time}] 待学习消息窗口
    pendingSeen: new Map(),      // content -> 次数 未到准入阈值的提取词
    extractionCooldowns: new Map(),
    submitTimes: new Map(),      // AI 提交黑话候选限频（内存态）
    feedbackTimes: new Map(),    // AI 反馈限频（内存态）
    researchingIds: new Set(),   // 正在研究中的候选 id，防止重复排队
    slangResearchBackoff: new Map(),
  };
  const learner = {
    sessions: new Set(),         // sessionId -> 学习会话
    collectors: new Map(),       // sessionId -> turn collector
    waiters: new Map(),          // sessionId -> [{resolve,reject,timer}]
  };
  const meme = {
    recentIds: [],               // 最近发过的表情，避开同分类重复
  };
  // 情绪/关系域：store 的初始化依赖 cfg / ROOT / STATE_DIR，必须留在 main() 原位。
  // 容器只预置空位，main() 初始化时把同一引用登记进来（const X = APP_STATE.affect.X = factory()）。
  // 这样域对象成为单一可见的边界，后续外移情绪函数只需注入 affect 一整块。
  const affect = {
    affinityStore: null,
    affinityShadow: null,
    axisSelfEval: null,
    tierStore: null,
    bondStageStore: null,
    tierVerifier: null,
    emotionStore: null,
    mindStore: null,
    tasteStore: null,
    legacyBackend: null,
    axesStore: null,
    legacyDb: null,
    peopleEmotion: null,
    emotionShadow: null,
    peerEmotionState: null,
  };
  const media = {
    generatedImageStore: new Map(),
    imageGenTimes: new Map(),
    videoGenTimes: new Map(),
    videoGenPending: new Map(),
    fallbackBurstTimes: new Map(),
    videoJobs: new Map(),
    memeJobs: new Map(),
    visionDescribeCache: new Map(),
    VISION_TWIN_MISSING: new Set(),
  };
  const turn = {
    pendingWakeSince: new Map(),
    turnDeliveredSeqs: new Map(),
    emptyTurnStreak: new Map(),
    turnLastEventAt: new Map(),
    activeWaits: new Map(),
    turnWaitCounts: new Map(),
    turnHardLimitNoted: new Map(),
    pendingWakeLeaseTimers: new Map(),
    wakeConfigMissCount: new Map(),
    emptyTurnRetryCount: new Map(),
    sendToolSucceededSessions: new Set(),
    voidedTurnSessions: new Set(),
    restoredDeliveredTurns: new Set(),
    modelCatalogErrorLogged: new Set(),
    pendingWakeKeys: new Set(),
    turnLeaseNoted: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    steerStats: null,
  };
  const tool = {
    tokenReissueAt: new Map(),
    toolNameReissueAt: new Map(),
    toolNameReissueCount: new Map(),
    turnToolIntentNames: new Map(),
    pendingIntentToolCalls: new Map(),
    toolCallNames: new Map(),
    pendingSendToolCalls: new Map(),
    toolTurnSeq: new Map(),
    toolTurnKey: new Map(),
    toolTurnStep: new Map(),
    toolTurnRepeat: new Map(),
    toolCallAxis: new Map(),
  };
  const session = {
    reverse: new Map(),
    sessionPromises: new Map(),
    sessionCreateAttemptAt: new Map(),
    promptQueues: new Map(),
    sessionModels: new Map(),
    queuedHintAt: new Map(),
    queueRetries: new Map(),
    sessionBornAtMap: new Map(),
    privateCtxRotatedAt: new Map(),
    promptOverflowAt: new Map(),
    retiredAgentTokens: new Map(),
    pendingRetireKeys: new Set(),
  };
  const model = {
    tokenLedger: null,
    tierQuality: null,
    groupBudgetReader: null,
    balanceGuardReader: null,
    snowlumaHealth: null,
  };
  return { delivery, slang, learner, meme, affect, media, turn, tool, session, model };
}
