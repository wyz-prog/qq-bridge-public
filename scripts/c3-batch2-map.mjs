// C-3 第二批域映射：变量名 → { 域, 类型 }。
// 类型 Map/Set = 引用恒定，容器预置同型空值、原处直取；
// Obj/Factory = 初始化是（可能跨行的）对象字面量或依赖 cfg 的工厂，容器预置 null、原处登记 `const X = APP_STATE.domain.X = <字面量/工厂>()`。
export const BATCH2 = {
  delivery: { voiceSendTimes: 'Map' },
  slang: { slangResearchBackoff: 'Map' },
  affect: {
    legacyBackend: 'Obj',
    axesStore: 'Factory', legacyDb: 'Factory', peopleEmotion: 'Factory',
    emotionShadow: 'Factory', peerEmotionState: 'Factory',
  },
  media: {
    generatedImageStore: 'Map', imageGenTimes: 'Map', videoGenTimes: 'Map',
    videoGenPending: 'Map', fallbackBurstTimes: 'Map', videoJobs: 'Map',
    memeJobs: 'Map', visionDescribeCache: 'Map', VISION_TWIN_MISSING: 'Set',
  },
  turn: {
    pendingWakeSince: 'Map', turnDeliveredSeqs: 'Map', emptyTurnStreak: 'Map',
    turnLastEventAt: 'Map', activeWaits: 'Map', turnWaitCounts: 'Map',
    turnHardLimitNoted: 'Map', pendingWakeLeaseTimers: 'Map',
    wakeConfigMissCount: 'Map', emptyTurnRetryCount: 'Map',
    sendToolSucceededSessions: 'Set', voidedTurnSessions: 'Set',
    restoredDeliveredTurns: 'Set', modelCatalogErrorLogged: 'Set',
    pendingWakeKeys: 'Set', turnLeaseNoted: 'Set',
    wakeConfigUpdatedKeys: 'Set', markReadCalledKeys: 'Set', steerStats: 'Obj',
  },
  tool: {
    tokenReissueAt: 'Map', toolNameReissueAt: 'Map', toolNameReissueCount: 'Map',
    turnToolIntentNames: 'Map', pendingIntentToolCalls: 'Map', toolCallNames: 'Map',
    pendingSendToolCalls: 'Map', toolTurnSeq: 'Map', toolTurnKey: 'Map',
    toolTurnStep: 'Map', toolCallAxis: 'Map',
  },
  session: {
    reverse: 'Map', sessionPromises: 'Map', sessionCreateAttemptAt: 'Map',
    promptQueues: 'Map', sessionModels: 'Map', queuedHintAt: 'Map',
    queueRetries: 'Map', sessionBornAtMap: 'Map', privateCtxRotatedAt: 'Map',
    promptOverflowAt: 'Map', retiredAgentTokens: 'Map', pendingRetireKeys: 'Set',
  },
  model: {
    tokenLedger: 'Factory', tierQuality: 'Factory',
    groupBudgetReader: 'Factory', balanceGuardReader: 'Factory', snowlumaHealth: 'Obj',
  },
};

export const INIT = {
  Map: () => 'new Map()',
  Set: () => 'new Set()',
  Obj: () => 'null',
  Factory: () => 'null',
};

export function flatten() {
  const out = [];
  for (const [domain, fields] of Object.entries(BATCH2)) {
    for (const [name, kind] of Object.entries(fields)) out.push({ domain, name, kind });
  }
  return out;
}
