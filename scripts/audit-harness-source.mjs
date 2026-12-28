/**
 * 从 audit-bridge-harness.mjs 的 bridgeHarness 里切出的段落（L591-L712，122 行）。
 * 由 scripts/factory-inner.mjs 生成：块原文逐字搬运（函数体内缩进保持 2 格不变），
 * 依赖全部经 env 传入，本模块不 import 任何东西，保证只有一份来源。
 */
export function buildHarnessSource(env) {
  const {
    fs, path, pathToFileURL, root, temp
  } = env;

  let source = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
  // 去掉顶层 import（VM 里靠 context 注入提供这些绑定）。
  // 必须按行处理：这些 import 有**多行**写法，用单行正则（/^import[\s\S]*?;/gm）会在
  // 第一个分号处停下，把紧跟其后的正常代码一起删掉（曾把 `cfg.socialV2.voice = {…}`
  // 整段吞掉，导致语音相关断言在虚拟环境里悄悄失真）。
  source = source.split(/\r?\n/).reduce((acc, line) => {
    if (acc.droppingImport) {
      if (/;\s*$/.test(line)) acc.droppingImport = false;
      return acc;
    }
    if (/^import[\s{*]/.test(line) || /^import\s+['"]/.test(line)) {
      if (!/;\s*$/.test(line)) acc.droppingImport = true;
      return acc;
    }
    acc.out.push(line);
    return acc;
  }, { out: [], droppingImport: false }).out.join('\n');
  source = source.replaceAll('import.meta.dirname', JSON.stringify(path.join(temp, 'src')));
  source = source.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.join(temp, 'src/bridge.js')).href));
  // 2026-12-16：拆分后 `Object.assign(S, {...})` / `Object.defineProperties(S, {...})`（S 的装配面）
  // 排在 SIGINT 处理器之后，只切到 SIGINT 会把它一起切掉 —— stage 里于是 `scope.loadConfig is not a function`。
  // 这里把「模块级名字挂到 S」那段原样接回去，但**不含** SIGINT/SIGTERM/uncaughtException/exit 处理器和 main().catch。
  const origin = source;
  const tailAt = origin.indexOf('// ---- 模块级名字挂到 S');
  if (tailAt < 0) throw new Error('[harness] 锚点漂移：bridge.js 里找不到「模块级名字挂到 S」段');
  const tailEndAt = origin.indexOf('main().catch(', tailAt);
  source = source.slice(0, source.indexOf("process.on('SIGINT'"))
    + '\n' + origin.slice(tailAt, tailEndAt > 0 ? tailEndAt : origin.length);
  source = source.replace('  bot.onPrivateMessage(async (event) => {', `
  return {
    ensureSession, ensureSlangLearnerSession, resolvePresetName, deliverPrompt, drainPromptQueue,
    sendToQQ, sendStickerV2, handleIncoming, startConsoleServer, cfg, state, api, promptQueues,
    getSocialV2State, appendSocialV2Message, recordSentMessagesV2,
    buildWakePromptV2, buildWakeSnapshotV2, sendWakePromptV2, socialV2,
    // 增量记忆注入（2026-11-17）：回归用例要能证明「第二轮不再全量重发」。
    buildOwnerMemoryInjection,
    syncStickerLibrary, getStickerImageData,
    refreshMode, modeAllowed, trackTurnEvent, replayPendingWakeReasonsV2,
    collectors, setupSleepTimerV2,
    getInitialPrompt, setInitialPrompt, loadInitialPrompts, formatInitialPromptV2,
    initialPrompts, initialPromptMaxChars,
    extractMediaFromSegments, segmentsToText, fetchOneBotImage, fetchMediaData, resolveMediaList,
    emojiCdnCandidates, getImageDimensions, acceptImageBuffer, MAX_MEDIA_BYTES, bot, unzipFirstImageBuffer,
    resolveSessionModel, resolveModelChain, advanceModelChain, modelChainCursor, modelChainDemotedAt, maybeRestoreModelChain,
    // 热重载后的链光标校验（2026-11-15）：用例要能断言「改链 → 光标回链头」，
    // 而不是只对着源码做字符串匹配。
    revalidateChainCursors, reloadConfigIntoMemory,
    modelTierFailAt, modelFailureCooldown, modelWindowOf, pickBiggerWindowTier,
    handleModelFailure, modelChainCapFails, MODEL_CHAIN_CAP_FALLBACK_N,
    // 容量类错误与退避调度（2026-11-15）：码道并发槽 TM.00001041 的「等够 65s 再重试」
    // 靠这两层配合——识别层（isCapacityErrorMsg）＋调度层（scheduleCapacityRetry 的 waitMs 下限）。
    // 只测决策层会漏掉「决定对了但只等 15s」这种半对，故一并暴露。
    isCapacityErrorMsg, scheduleCapacityRetry, capacityRetryState,
    // 模型链策略（2026-11-04）：隔离范围 / 受保护 provider / 升档判定 / 逐档探针。
    // 这些是「为什么停在最低档」「为什么整厂被隔离」的直接证据面，回归测试要能断言。
    quarantineTier, quarantineTierUntil, releaseTierQuarantine,
    modelTierQuarantine, modelProviderQuarantine, modelTierCooldown,
    isTierBlocked, chainPolicy, tierProbe, quotaMonitorState,
    // PROBE_GATE（2026-11-11）：探针结论落地函数，回归用例要能直接喂 ping/usage 结论。
    applyProbeResult, saveModelChainState, loadModelChainState,
    // 实时健康层（2026-11-08 链尾回绕护栏要用它造「这档最近真挂过」的证据）。
    tierHealth, recordTierOutcome,
    // 自适应调控（2026-11-08）：失败即时复评 / 升档护栏 / 日切自动解禁。
    adaptiveRegulateCfg, shouldReactToTierFailure, upgradeGuardDecision, lastBadAtOf, isDailyResetFailure,
    ADAPTIVE_REGULATE_DEFAULTS, recentTierFailKeys, noteReactiveFailure, otherFailureKeysOf,
    pickUpgradeTarget, evaluateUpgradeAll, noteTierFailure, tierRecentFails,
    // 额度利用率（2026-11-15）：智能跳档的额度护栏按 provider 取这一份比例，
    // 回归要能断言「积分余额也被折算进去」（码道/果办这类探针 skip 的档）。
    quotaRatioOf,
    // 临期积分促销（2026-11-16）：自动方案按台账+实时积分算，智能跳档负责执行。
    // 回归要能断言「临期且烧不完 → 顶链首；销完/不临期 → 自动撤」以及 neverPaid 例外。
    effectivePromotion, manualPromotion, autoPromotion, promoKindOf,
    promotionSurplusOf, computePromotionCandidates, promotionPolicyCfg,
    promoExclusionDecision, usableChainTierCount,
    maintainPoolLedger, applyLedgerSpend, applyLedgerTopUp,
    refreshAutoPromotion, autoPromotionPlan: () => autoPromotionPlan,
    decideSmartSwitch, smartRegulate,
    // 促销到期退出（2026-11-16）：用例要能断言「到点作废应用记录、抬 epoch」，而不是只读源码。
    schedulePromotionExpiry, modelAppliedSessions, sessionModelCache,
    modelSelectionEpoch: () => modelSelectionEpoch,
    pickDowngradeTier, rotateForWindowShrink,
    chainIndexForContext, currentContextTokens,
    // 群聊付费天花板（2026-11-04）：回归测试要能直接断言免费段边界。
    kindCeilingOf, clampKindCeiling, rawChain, chainSignature,
    // 1261 升档余震（2026-11-04）：升档后 90s 内的重复 1261 不算失败证据，
    // 否则同一回合在旧模型上再撞一次就会被判成「压缩无效」直接退会话。
    promptOverflowStreak, promptOverflowAscendAt, overflowAftershock,
    PROMPT_OVERFLOW_AFTERSHOCK_MS,
    // 退役令牌宽限（2026-11-04）：换本子瞬间在途回合手里还是旧令牌，
    // 立刻吊销会让整轮 QQ 工具调用 403，鱼只能空转一轮。这里锁住 5 分钟宽限。
    retiredAgentTokens, agentTokenInGrace, AGENT_TOKEN_GRACE_MS,
    isConversationBusyV2, v2TurnStartAt, turnLeaseNoted, TURN_BUSY_LEASE_MS, TURN_HARD_LIMIT_MS, PENDING_WAKE_STUCK_MS,
    sessionCreateAttemptAt, SESSION_CREATE_THROTTLE_MS, pendingWakeKeys, pendingWakeSince,
    activeWaits, isWaitBusyV2, ACTIVE_WAIT_BUSY_MS, busyReasonV2, turnLastEventAt, TURN_EVENT_IDLE_BREAK_MS,
    // 2026-12-09 A/C/D 方案：私聊回合看门狗、暂存唤醒合并与观测账，回归用例要能直接触发/断言。
    privateTurnWatchdogTick, privateTurnWatchdog, enqueuePendingWakeReasonV2, pendingWakeStats,
    settingFromDshNamespace, selfIdentityTextV2, buildWakeReminderPromptV2,
    getMode() { return currentMode; },
    setSelfIdentity(display, id) {
      selfDisplayName = String(display ?? '');
      selfUserId = String(id ?? '');
      selfNickname = selfDisplayName.toLowerCase() || 'deepseek';
    },
    flushQueue, retireSession,
    // 会话标题 + 旧会话回收（2026-11-05）：
    //   · 标题必须等于 QQ 账号名（私聊备注/昵称），否则 DSH 列表全是一模一样的
    //     「【当前时间】…」，老大认不出谁是谁；
    //   · 被换掉的会话要按「在册 + 无映射 + 文件安静」三条一起判才归档，私聊不能放宽。
    resolveSessionTitle, applySessionTitle, reconcileSessionTitles, fetchPeerDisplayName,
    DSH_AUTO_TITLE_RE, findSupersededBridgeSessions, sweepSupersededBridgeSessions,
    canArchiveSupersededPrivate, sessionRetentionCfg,
    // 压缩规避（2026-11-05）：到 DSH 压缩触发点前先换本子，别让免费摘要模型
    // 20-30 秒一次、还 429 重试烧请求。
    compactionGuardCfg, loadCompactionPolicies, compactionTriggerTokens, maybeRotateBeforeCompaction,
    voiceCfg, voiceLibrary, resolveVoicePathForV2, resolveVoicePathForOperator,
    voiceBudgetCheck, sendVoiceV2, sendVoiceForV2, assertOutboundAuditOk,
    setMode(value) { currentMode = value; },
    setReady(value) { dshReady = value; },
    setPresets(value) { dshPresetIds = value; dshDefaultPreset = 'standard'; },
    resetEpoch() { sessionEpoch++; },
  };
  bot.onPrivateMessage(async (event) => {`);

  return source;
}
