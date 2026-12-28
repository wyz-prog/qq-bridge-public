/**
 * console-route-deps.js — 控制台路由模块的依赖装配（2026-12-27）
 *
 * 为什么单独拎出来：
 *   console-route-table.js 已到 825 行，超过 arch-guard 的 800 行上限。该文件本身是
 *   一条 if 链（哪个端点归谁），但尾部每个「已搬出的路由族」都在原地摊开一整张
 *   `{ ...三十个 scope.xxx }` 依赖清单——真正属于表格的只有「一行调用」，
 *   装配细节占了三十多行，把文件顶过上限。
 *   把这些清单搬到本模块：表格回归成纯分发，改依赖时也不必再动那条长 if 链；
 *   表格文件的体积就不再随路由族数量线性膨胀。
 *
 * 纪律（改动这几张清单前先读）：
 *   · 只做「取值装配」，不在此处做任何判断、变换或兜底——原样搬运，避免把语义
 *     悄悄挪进装配层；
 *   · 必须是 getter 的地方（currentMode / socialV2.paused）保持箭头函数，别改成值拷贝：
 *     那些值每轮都会变，拷一次就是永久的旧值；
 *   · sessionEpoch 是表格文件里的 let，模块内部写不到，只能由这里传自增回调，语义同原处。
 */

/** 统一发送端点（src/console-routes-send-unified.js）的依赖。 */
export function buildSendUnifiedDeps(scope, { sendJson, readBody }) {
  return {
    sendJson, readBody,
    log: scope.log, appendActivity: scope.appendActivity, cfg: scope.cfg, unquoteJsonString: scope.unquoteJsonString,
    getCurrentMode: () => scope.currentMode,
    isPaused: () => scope.socialV2.paused,
    tokenCanSendTo: scope.tokenCanSendTo, v2ToolEnabled: scope.v2ToolEnabled, shouldBlockSilentReply: scope.shouldBlockSilentReply, modeAllowed: scope.modeAllowed,
    resolveAtTargetV2: scope.resolveAtTargetV2, getSocialV2State: scope.getSocialV2State, resolveReplyTargetV2: scope.resolveReplyTargetV2, pickSendMaxChars: scope.pickSendMaxChars,
    cleanOutbound: scope.cleanOutbound, sanitizeOutgoingBubbles: scope.sanitizeOutgoingBubbles, applyRepeatGuardV2: scope.applyRepeatGuardV2,
    sendMessagesV2: scope.sendMessagesV2, recordSentMessagesV2: scope.recordSentMessagesV2, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2,
  };
}

/** 会话生命周期端点（src/console-routes-session-lifecycle.js）的依赖。 */export function buildSessionLifecycleDeps(scope, { readBody, sendJson }) {
  return {
    readBody, sendJson,
    isOwnerPrivateKey: scope.isOwnerPrivateKey, markRetiredSessionTitle: scope.markRetiredSessionTitle, cancelPendingEntry: scope.cancelPendingEntry,
    drainPromptQueue: scope.drainPromptQueue, cancelSocialTimers: scope.cancelSocialTimers, clearSocialV2Timers: scope.clearSocialV2Timers, dropPendingWakeKey: scope.dropPendingWakeKey, saveSocialV2State: scope.saveSocialV2State,
    drainAllPromptQueues: scope.drainAllPromptQueues, cancelAllSocialTimers: scope.cancelAllSocialTimers, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, log: scope.log, forgetAgentToken: scope.forgetAgentToken,
    saveState: scope.saveState, withTimeout: scope.withTimeout, canArchiveSession: scope.canArchiveSession, unwrap: scope.unwrap,
    reverse: scope.reverse, sendToolSucceededSessions: scope.sendToolSucceededSessions, pendingSendToolCalls: scope.pendingSendToolCalls, v2TurnStartAt: scope.v2TurnStartAt, turnLeaseNoted: scope.turnLeaseNoted,
    toolCallNames: scope.toolCallNames, pending: scope.pending, queued: scope.queued, queuedHintAt: scope.queuedHintAt, sessionPromises: scope.sessionPromises, slangWindows: scope.slangWindows,
    slangExtractionCooldowns: scope.slangExtractionCooldowns, slangSubmitTimes: scope.slangSubmitTimes, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, markReadCalledKeys: scope.markReadCalledKeys,
    wakeConfigMissCount: scope.wakeConfigMissCount, modelAppliedSessions: scope.modelAppliedSessions, collectors: scope.collectors, messageMediaStore: scope.messageMediaStore, seenForwardIds: scope.seenForwardIds,
    CONVERSATION_TOKENS: scope.CONVERSATION_TOKENS, KNOWN_AGENT_TOKENS: scope.KNOWN_AGENT_TOKENS,
    state: scope.state, social: scope.social, socialV2: scope.socialV2, api: scope.api,
    DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, STATE_DIR: scope.STATE_DIR, ACTIVITY_LOG: scope.ACTIVITY_LOG,
    bumpSessionEpoch: () => { scope.sessionEpoch += 1; },
  };
}

/**
 * memory 六端点（stats/append/update/query/remove/clear，src/console-routes-social-memory.js）的依赖。
 * experienceConfig / forgetConfig 是闭包：每次调用才去读 cfg，别改成提前取好的值。
 */
export function buildMemoryDeps(scope, { readBody, sendJson }) {
  return {
    readBody, sendJson, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
    getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, appendMemoryV2: scope.appendMemoryV2, formatMemoryV2: scope.formatMemoryV2,
    experienceConfig: () => scope.resolveExperienceConfig(scope.cfg),
    forgetConfig: () => scope.resolveForgetConfig(scope.cfg),
    readInjectStats: scope.readInjectStats, loadExperiences: scope.loadExperiences, effectiveMaxItems: scope.effectiveMaxItems,
    decayTopics: scope.decayTopics, decayImpressions: scope.decayImpressions, reinforceMemory: scope.reinforceMemory, isImpressionDueForReinforcement: scope.isImpressionDueForReinforcement,
    splitTraitText: scope.splitTraitText, redactKnownTokensOnly: scope.redactKnownTokensOnly, stateDir: scope.STATE_DIR,
  };
}

/** 图片/表情查询与视频抽帧（src/console-routes-media-inspect.js）的依赖。getCfg / getCurrentMode 保持 getter。 */
export function buildMediaInspectDeps(scope, { sendJson }) {
  return {
    sendJson, log: scope.log, v2ToolEnabled: scope.v2ToolEnabled, agentTokenOk: scope.agentTokenOk, modeAllowed: scope.modeAllowed, findMessageMedia: scope.findMessageMedia, fetchMediaData: scope.fetchMediaData,
    autoRememberViewed: scope.autoRememberViewed, pickBestVideoMedia: scope.pickBestVideoMedia, videoMediaToImageParts: scope.videoMediaToImageParts, cacheModelMedia: scope.cacheModelMedia,
    getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
  };
}
