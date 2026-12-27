// 2026-12-27 从 console-route-table.js 搬出：原 handleConsoleRouteChainInner（785 行）按语义切段后，
// 本文件承载其中「桥接配置与测试发送 / 社交收发 / 媒体 / 贴纸 / 等待与诊断段」。段函数协议与搬出前一致：命中已处理 return true，未命中 return false。
// 拆模块是为了同时满足 size 闸（单函数有效行 ≥100 即红）与 file-cap 闸（单文件行数上限）。
import { createReviewModelRoutes } from './console-routes-review-model.js';

async function dispatchBridgeConfigAndTestSend(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // 全程在 DSH 内部、本机工作区里跑，不碰 QQ；这里只做「读档案 / 建房间 / 开一轮」。
    // 桥接自身配置端点已搬出：src/console-routes-bridge-config.js（2026-12-15 第十刀）
    // 三个 let 写点（modelCatalogInFlight / modelSelectionEpoch / stateDirHardened）全走回调。
    if (await scope.createBridgeConfigRoutes({
      reloadConfigIntoMemory: scope.reloadConfigIntoMemory, sendJson, readBody, withTimeout: scope.withTimeout, log: scope.log,
      normalizeReasoningEffort: scope.normalizeReasoningEffort, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, hardenStateDirAcl: scope.hardenStateDirAcl, unwrap: scope.unwrap,
      manualDirCommand: scope.manualDirCommand, cfg: scope.cfg, modelCatalogErrorLogged: scope.modelCatalogErrorLogged, REASONING_EFFORT_OPTIONS: scope.REASONING_EFFORT_OPTIONS,
      REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT, ROOT: scope.ROOT, STATE_DIR: scope.STATE_DIR, fetchModelCatalog: scope.fetchModelCatalog,
      getModelCatalogInFlight: () => scope.modelCatalogInFlight,
      setModelCatalogInFlight: (v) => { scope.modelCatalogInFlight = v; },
      bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; },
      getStateDirHardened: () => scope.stateDirHardened,
      setStateDirHardened: (v) => { scope.stateDirHardened = v; },
    })({ req, url })) return true;
    // ── 控制台访问令牌（可手动修改/生成随机） ─────────────────────────────
    // ── 控制台访问令牌 /api/console/token（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // ── 测试发送消息（强制走白名单校验） ───────────────────────────────────
    // 测试发送（第 66 刀搬出）：四道闸（洗文本 → 出口检查 → 白名单 → 模式）顺序不变。
    // currentMode 是 let 会被改写、bot 定义在一万六千行之后，两个都走 getter。
    if (scope.createTestSendRoutes({
      sendJson, readBody, cfg: scope.cfg, STATE_DIR: scope.STATE_DIR, cleanOutbound: scope.cleanOutbound, guardEgress: scope.guardEgress, allowed: scope.allowed, modeAllowed: scope.modeAllowed,
      buildSdkOutSegments: scope.buildSdkOutSegments, redactKnownTokensOnly: scope.redactKnownTokensOnly, openRecallWindow: scope.openRecallWindow, log: scope.log,
      getCurrentMode: () => scope.currentMode,
      getBot: () => scope.bot
    })({ req, url })) return true;
  return false;
}

async function dispatchSocialLegacyAndV2Agent(scope, ctx) {
  const { SECURITY_HEADERS, readBody, req, res, sendJson, url } = ctx;
    // 一代社交配置/状态/关系网（第 65 刀搬出）：5 条端点一次接管，不是自己的一律 return false 交下游。
    if (scope.createSocialLegacyRoutes({
      sendJson, readBody, cfg: scope.cfg, ROOT: scope.ROOT, path: scope.path, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, log: scope.log,
      social: scope.social, enterActive: scope.enterActive, leaveActive: scope.leaveActive, flushSummaries: scope.flushSummaries,
      buildRelationsGraph: scope.buildRelationsGraph, tierStore: scope.tierStore, axesStore: scope.axesStore, affinityStore: scope.affinityStore
    })({ req, url })) return true;
    // ── 社交关系网（2026-11-19；2026-11-27 补阶梯与关系动态）：只读聚合，供控制台「关系网」页 ──
    // 只读投影：人物/好感来自 emotion.db，关系边来自 person_relation；
    // 阶梯/五轴由 tierStore/axesStore 现算后传入（衰减已算好），接口不写库。
    // ── 她的日记（2026-12-01，只有一本）：控制台「小吉的日常生活 · 日记」页 ──────────
    if (scope.createDiaryRoutes({ sendJson })({ req, url })) return true;
  if (createReviewModelRoutes({ sendJson })({ req, url })) return true;
    if (await scope.createAlbumRoutes({ sendJson, SECURITY_HEADERS, worldDir: scope.worldDir })({ req, url, res })) return true;
    // ── 仿真群友模式（社交引擎）配置 ──────────────────────────────────────
    // ── 后台控制端引导：向指定会话的 DSH agent 投递提醒 ──────────────────
    // ── 后台控制端提醒 /api/console/notify-ai（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // ── 二代仿真模式（reserved2）内部 Agent API ─────────────────────────
    if (!scope.createConsoleRoutesSocialV2AgentImpl) scope.createConsoleRoutesSocialV2AgentImpl = scope.createConsoleRoutesSocialV2Agent({ getModelSelectionEpoch: () => scope.modelSelectionEpoch, setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; }, getDailyBriefRebuildAt: () => scope.dailyBriefRebuildAt, setDailyBriefRebuildAt: (v) => { scope.dailyBriefRebuildAt = v; }, getRoleInjectMaxChars: () => scope.roleInjectMaxChars, setRoleInjectMaxChars: (v) => { scope.roleInjectMaxChars = v; }, modelSelectionEpoch: scope.modelSelectionEpoch, fs: scope.fs, path: scope.path, CREDIT_SNAPSHOT_FILE: scope.CREDIT_SNAPSHOT_FILE, DAILY_BRIEF_FILE: scope.DAILY_BRIEF_FILE, KB_GATE_SCRIPT: scope.KB_GATE_SCRIPT, MODEL_CHAIN_STATE_PATH: scope.MODEL_CHAIN_STATE_PATH, PRESET_BACKUP_DIR: scope.PRESET_BACKUP_DIR, PRESET_NAMES: scope.PRESET_NAMES, QUOTA_MONITOR_PATH: scope.QUOTA_MONITOR_PATH, ROLE_CONTENT_MAX_BYTES: scope.ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX: scope.ROLE_NAME_MAX, ROOT: scope.ROOT, SLANG_ARCHIVE_DIR: scope.SLANG_ARCHIVE_DIR, SLANG_SEED_NOTICE: scope.SLANG_SEED_NOTICE, SLANG_SEED_URL: scope.SLANG_SEED_URL, SLANG_STATUS: scope.SLANG_STATUS, SOCIAL_V2_FILE: scope.SOCIAL_V2_FILE, STATE_DIR: scope.STATE_DIR, TOKEN_USAGE_FILE: scope.TOKEN_USAGE_FILE, __dirname: scope.__dirname, acknowledgeMessagesV2: scope.acknowledgeMessagesV2, agentTokenOk: scope.agentTokenOk, allowSlangSubmit: scope.allowSlangSubmit, api: scope.api, appendActivity: scope.appendActivity, appendMemoryV2: scope.appendMemoryV2, applyRoleInjectLimit: scope.applyRoleInjectLimit, applyYesterday: scope.applyYesterday, atomicWriteJson: scope.atomicWriteJson, atomicWriteText: scope.atomicWriteText, backupPresetFile: scope.backupPresetFile, bjDay: scope.bjDay, buildDayTimeline: scope.buildDayTimeline, buildMemeContext: scope.buildMemeContext, buildSlangContext: scope.buildSlangContext, buildTasteLine: scope.buildTasteLine, cancelReplyCheckV2: scope.cancelReplyCheckV2, canonicalV2Key: scope.canonicalV2Key, cfg: scope.cfg, chainRate: scope.chainRate, chatDayOf: scope.chatDayOf, clearAllPendingWakeLeases: scope.clearAllPendingWakeLeases, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, collectors: scope.collectors, computeWakeSafetyV2: scope.computeWakeSafetyV2, concurrencySnapshot: scope.concurrencySnapshot, confirmedSlangListV2: scope.confirmedSlangListV2, createInitialPromptRoutes: scope.createInitialPromptRoutes, createKnowledgeRoutes: scope.createKnowledgeRoutes, createLibraryRoutes: scope.createLibraryRoutes, createMarkReadRoute: scope.createMarkReadRoute, createModelChainRoutes: scope.createModelChainRoutes, createOwnerTodoRoutes: scope.createOwnerTodoRoutes, createProbeDetectRoutes: scope.createProbeDetectRoutes, createPromptRoute: scope.createPromptRoute, createRolePresetRoutes: scope.createRolePresetRoutes, createSessionsRoutes: scope.createSessionsRoutes, createSlangEntry: scope.createSlangEntry, createSlangRoutes: scope.createSlangRoutes, createSocialConfigRoute: scope.createSocialConfigRoute, createSocialReadRoutes: scope.createSocialReadRoutes, createSocialSelfwakeRoutes: scope.createSocialSelfwakeRoutes, createSocialWakeConfigRoute: scope.createSocialWakeConfigRoute, createSocialWakeRoutes: scope.createSocialWakeRoutes, createSocialWindowRoutes: scope.createSocialWindowRoutes, createStateRoutes: scope.createStateRoutes, currentMemeTaste: scope.currentMemeTaste, currentMode: scope.currentMode, currentRoleHint: scope.currentRoleHint, currentRoleHintV2: scope.currentRoleHintV2, dailyBriefRebuildAt: scope.dailyBriefRebuildAt, describePreSleepBlock: scope.describePreSleepBlock, detectAbandon: scope.detectAbandon, detectEmotionEvents: scope.detectEmotionEvents, detectFarewell: scope.detectFarewell, drainAllPromptQueues: scope.drainAllPromptQueues, emotionKeyOf: scope.emotionKeyOf, emotionProactiveFactorV2: scope.emotionProactiveFactorV2, emotionStore: scope.emotionStore, ensureWakeableV2: scope.ensureWakeableV2, execFile: scope.execFile, execFileSync: scope.execFileSync, extractPresetPrefix: scope.extractPresetPrefix, fillSeedMeaning: scope.fillSeedMeaning, forgetAgentToken: scope.forgetAgentToken, formatMemoryV2: scope.formatMemoryV2, formatParticipationV2: scope.formatParticipationV2, formatRemainingMs: scope.formatRemainingMs, getGuardian: scope.getGuardian, getRaccoonUsage: scope.getRaccoonUsage, getSocialV2State: scope.getSocialV2State, harvestThoughtsFromMemoryV2: scope.harvestThoughtsFromMemoryV2, healthSnapshot: scope.healthSnapshot, initialPromptMaxChars: scope.initialPromptMaxChars, initialPrompts: scope.initialPrompts, initialPromptsWritable: scope.initialPromptsWritable, installedPresetYaml: scope.installedPresetYaml, isConversationBusyV2: scope.isConversationBusyV2, isCrossSessionUse: scope.isCrossSessionUse, isOwnerPrivateKey: scope.isOwnerPrivateKey, isPrivateKey: scope.isPrivateKey, isSleepingConfigV2: scope.isSleepingConfigV2, isTierBlocked: scope.isTierBlocked, knownPresetName: scope.knownPresetName, listDayKeys: scope.listDayKeys, listOwnerTodo: scope.listOwnerTodo, listPresetBackups: scope.listPresetBackups, loadConstitution: scope.loadConstitution, loadLibraryIndex: scope.loadLibraryIndex, loadMemeIndex: scope.loadMemeIndex, log: scope.log, lookupSlangSeed: scope.lookupSlangSeed, markOwnerTodoDone: scope.markOwnerTodoDone, markReadCalledKeys: scope.markReadCalledKeys, memeEnabled: scope.memeEnabled, mergeEvidence: scope.mergeEvidence, mergeLocalUsage: scope.mergeLocalUsage, mergeUsage: scope.mergeUsage, modeAllowed: scope.modeAllowed, modelAppliedSessions: scope.modelAppliedSessions, modelChainIndexOf: scope.modelChainIndexOf, modelPickerSnapshot: scope.modelPickerSnapshot, modelProviderQuarantine: scope.modelProviderQuarantine, modelTierCooldown: scope.modelTierCooldown, modelTierFailAt: scope.modelTierFailAt, modelTierQuarantine: scope.modelTierQuarantine, muteStatusText: scope.muteStatusText, normalizeSpeakerIdsV2: scope.normalizeSpeakerIdsV2, noteModelMessagesV2: scope.noteModelMessagesV2, ownerTodoView: scope.ownerTodoView, parseCreditTable: scope.parseCreditTable, pending: scope.pending, pendingSendToolCalls: scope.pendingSendToolCalls, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeSince: scope.pendingWakeSince, pickWakeTriggersV2: scope.pickWakeTriggersV2, preSleepRemainingMs: scope.preSleepRemainingMs, preSleepWaitBlockedV2: scope.preSleepWaitBlockedV2, preSleepWaitMsV2: scope.preSleepWaitMsV2, presetPromptBlockers: scope.presetPromptBlockers, presetPromptWarnings: scope.presetPromptWarnings, presetSourceYaml: scope.presetSourceYaml, presetStatus: scope.presetStatus, providerOf: scope.providerOf, publicSlangEntry: scope.publicSlangEntry, queryArchiveShards: scope.queryArchiveShards, queueSlangTask: scope.queueSlangTask, readConfigObject: scope.readConfigObject, readCredential: scope.readCredential, readDayUsage: scope.readDayUsage, readJsonSafe: scope.readJsonSafe, readPresetPromptText: scope.readPresetPromptText, readRoleContent: scope.readRoleContent, readRoleState: scope.readRoleState, readThroughSeqV2: scope.readThroughSeqV2, reconcileSessionTitles: scope.reconcileSessionTitles, redactKnownTokensOnly: scope.redactKnownTokensOnly, refreshAllDefaultWakeConfigsV2: scope.refreshAllDefaultWakeConfigsV2, refreshGroupMuteV2: scope.refreshGroupMuteV2, renderPresetPromptYaml: scope.renderPresetPromptYaml, reopenOwnerTodo: scope.reopenOwnerTodo, replyTimingV2: scope.replyTimingV2, requestedReadThroughSeqV2: scope.requestedReadThroughSeqV2, resolveConstitutionConfig: scope.resolveConstitutionConfig, resolveEmotionConfig: scope.resolveEmotionConfig, resolveModelChain: scope.resolveModelChain, retireSession: scope.retireSession, reverse: scope.reverse, roleCharStats: scope.roleCharStats, roleFilePath: scope.roleFilePath, roleInjectMaxChars: scope.roleInjectMaxChars, roleSectionReport: scope.roleSectionReport, roleSummaries: scope.roleSummaries, roleWarnings: scope.roleWarnings, runSlangResearch: scope.runSlangResearch, sanitizeRoleName: scope.sanitizeRoleName, saveModelChainState: scope.saveModelChainState, saveSlangStore: scope.saveSlangStore, saveSocialV2State: scope.saveSocialV2State, saveState: scope.saveState, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2, searchSlangSeed: scope.searchSlangSeed, seenForwardIds: scope.seenForwardIds, selfDisplayName: scope.selfDisplayName, selfIdentityTextV2: scope.selfIdentityTextV2, selfUserId: scope.selfUserId, sendToolSucceededSessions: scope.sendToolSucceededSessions, sendWakePromptV2: scope.sendWakePromptV2, sessionEpoch: scope.sessionEpoch, sessionModels: scope.sessionModels, sessionPromises: scope.sessionPromises, setInitialPrompt: scope.setInitialPrompt, setupSleepTimerV2: scope.setupSleepTimerV2, slangEntries: scope.slangEntries, slangSeedStats: scope.slangSeedStats, snapshotOf: scope.snapshotOf, socialV2: scope.socialV2, spawn: scope.spawn, speakGateBlockV2: scope.speakGateBlockV2, state: scope.state, stickerEnabled: scope.stickerEnabled, stickerEntries: scope.stickerEntries, stopRetiredSessionWork: scope.stopRetiredSessionWork, summarizeAndPurgeSlangSessions: scope.summarizeAndPurgeSlangSessions, sweepOrphanMachineSessions: scope.sweepOrphanMachineSessions, sweepOwnerTodo: scope.sweepOwnerTodo, sweepSupersededBridgeSessions: scope.sweepSupersededBridgeSessions, syncStickerLibrary: scope.syncStickerLibrary, tasteCfg: scope.tasteCfg, tasteEnabled: scope.tasteEnabled, tasteSnapshotForPrompt: scope.tasteSnapshotForPrompt, tierQuotaStrikes: scope.tierQuotaStrikes, tiersOfProvider: scope.tiersOfProvider, tokenCanReadSession: scope.tokenCanReadSession, toolCallNames: scope.toolCallNames, turnLeaseNoted: scope.turnLeaseNoted, unreadNewerThanReplyV2: scope.unreadNewerThanReplyV2, unwrap: scope.unwrap, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, v2TurnStartAt: scope.v2TurnStartAt, validateRoleContent: scope.validateRoleContent, validateRoleName: scope.validateRoleName, voiceCfg: scope.voiceCfg, voiceLibrary: scope.voiceLibrary, wakeConfigMissCount: scope.wakeConfigMissCount, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, withFaceImages: scope.withFaceImages, writeRoleContent: scope.writeRoleContent, writeRoleState: scope.writeRoleState });
    if (await scope.createConsoleRoutesSocialV2AgentImpl({ req, url, readBody, sendJson })) return true;
    // 操作者预写的「会话初始提示词」：控制台专用（AI 既读不到也改不了 —— adminOnlyV2Paths）。
    // 内容只在该会话**首次唤醒**（bootstrap）时注入一次，见 buildWakePromptV2。
    // ── 会话初始提示词已搬出（src/console-routes-initial-prompt.js，第四十一刀）──
    if (await scope.createSendBurstRoute({ readBody, groupBudgetSendError: scope.groupBudgetSendError, sendJson, cfg: scope.cfg, pickSendMaxChars: scope.pickSendMaxChars, log: scope.log, applyRepeatGuardV2: scope.applyRepeatGuardV2, tokenCanSendTo: scope.tokenCanSendTo, identityTokenOk: scope.identityTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, shouldBlockSilentReply: scope.shouldBlockSilentReply, cleanOutbound: scope.cleanOutbound, getSocialV2State: scope.getSocialV2State, computeGapsV2: scope.computeGapsV2, sendMessagesV2: scope.sendMessagesV2, resolveReadDelayV2: scope.resolveReadDelayV2, recordSentMessagesV2: scope.recordSentMessagesV2, saveSocialV2State: scope.saveSocialV2State, appendActivity: scope.appendActivity, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, findCjkSpaceWarning: scope.findCjkSpaceWarning, findSplitBoundaryWarning: scope.findSplitBoundaryWarning })(req, url)) return true;
    if (await scope.createSendMessageRoute({ readBody, groupBudgetSendError: scope.groupBudgetSendError, sendJson, cfg: scope.cfg, pickSendMaxChars: scope.pickSendMaxChars, log: scope.log, applyRepeatGuardV2: scope.applyRepeatGuardV2, tokenCanSendTo: scope.tokenCanSendTo, identityTokenOk: scope.identityTokenOk, identityQuotaStatus: scope.identityQuotaStatus, describeIdentityQuota: scope.describeIdentityQuota, selfSpeechElsewhere: scope.selfSpeechElsewhere, noteSelfSpeech: scope.noteSelfSpeech, describeSpeechElsewhere: scope.describeSpeechElsewhere, noteSelfPresence: scope.noteSelfPresence, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, resolveAtTargetV2: scope.resolveAtTargetV2, shouldBlockSilentReply: scope.shouldBlockSilentReply, cleanOutbound: scope.cleanOutbound, computeGapsV2: scope.computeGapsV2, getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, peopleEmotion: scope.peopleEmotion, saveSocialV2State: scope.saveSocialV2State, resolveReplyTargetV2: scope.resolveReplyTargetV2, sendMessagesV2: scope.sendMessagesV2, resolveReadDelayV2: scope.resolveReadDelayV2, recordSentMessagesV2: scope.recordSentMessagesV2, recordServeSuccessFor: scope.recordServeSuccessFor, appendActivity: scope.appendActivity, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, findCjkSpaceWarning: scope.findCjkSpaceWarning, findSplitBoundaryWarning: scope.findSplitBoundaryWarning, noteModelMessagesV2: scope.noteModelMessagesV2, steerStats: scope.steerStats, turnDeliveredSeqs: scope.turnDeliveredSeqs })(req, url)) return true;
    if (await scope.createSentAckRoute({ readBody, sendJson, cfg: scope.cfg, log: scope.log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, recordSentMessagesV2: scope.recordSentMessagesV2, recordServeSuccessFor: scope.recordServeSuccessFor, appendActivity: scope.appendActivity, tokenCanSendTo: scope.tokenCanSendTo, v2SessionAllowed: scope.v2SessionAllowed, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, shouldBlockSilentReply: scope.shouldBlockSilentReply, identityTokenOk: scope.identityTokenOk, noteSelfSpeech: scope.noteSelfSpeech, noteSelfPresence: scope.noteSelfPresence, redactKnownTokensOnly: scope.redactKnownTokensOnly })(req, url)) return true;
    if (await scope.createSocialActionDispatcher(scope, { readBody, sendJson })({ req, url })) return true;
  return false;
}

async function dispatchSocialMediaAndSendOperator(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // ── 表情包体系（reserved2） ──────────────────────────────────────
    // ── 「把图给模型看」两端点已搬出（src/console-routes-social-media.js）──
    const socialMediaRoutes = scope.createSocialMediaRoutes({
      sendJson, stickerEnabled: scope.stickerEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getStickerImageData: scope.getStickerImageData, safeFetchBuffer: scope.safeFetchBuffer, getImageDimensions: scope.getImageDimensions, toModelMedia: scope.toModelMedia,
      mimeFromBuffer: scope.mimeFromBuffer, mimeFromUrl: scope.mimeFromUrl, root: scope.ROOT,
      maxMediaBytes: scope.MAX_MEDIA_BYTES, maxMediaPixels: scope.MAX_MEDIA_PIXELS,
    });
    {
      const mediaRoute = socialMediaRoutes[`${req.method} ${url.pathname}`];
      if (mediaRoute) { await mediaRoute({ req, url }); return true; }
    }
    // ── 表情库四端点已搬出（src/console-routes-social-stickers.js）──────────
    const socialStickerRoutes = scope.createSocialStickerRoutes({
      sendJson, readBody, stickerEnabled: scope.stickerEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      applyStickerNoteV2: scope.applyStickerNoteV2, setStickerRemarkV2: scope.setStickerRemarkV2, syncStickerLibrary: scope.syncStickerLibrary, formatStickerList: scope.formatStickerList,
      stickerEntries: scope.stickerEntries, stickerSyncedAt: scope.stickerSyncedAt, getCfg: () => scope.cfg, log: scope.log,
      tryReserveForceSync: () => {
        const now = Date.now();
        if (now - scope.lastForcedAgentStickerSync < 10000) return false;
        scope.lastForcedAgentStickerSync = now;
        return true;
      },
    });
    {
      const stickerRoute = socialStickerRoutes[`${req.method} ${url.pathname}`];
      if (stickerRoute) { await stickerRoute({ req, url }); return true; }
    }
    // ── 操作者发送通道（语音/文件，4 个 pathname）已搬出（src/console-routes-send-operator.js，第五十三刀）──
    // 不套会话/模式闸门（操作者可能不在任何会话里），白名单 + 频次预算 + 文件名审计都在模块内。
    // 两个 /api/send/* 别名是 AI 工具入口：带 x-agent-token 一律 403 打回，别改成放行。
    {
      const sendOperatorRoutes = scope.createSendOperatorRoutes({
        sendJson, readBody, log: scope.log, appendActivity: scope.appendActivity, cfg: scope.cfg, parseTargetKey: scope.parseTargetKey, modeAllowed: scope.modeAllowed,
        getCurrentMode: () => scope.currentMode,
        voiceCfg: scope.voiceCfg, resolveVoicePathForOperator: scope.resolveVoicePathForOperator, resolveAudioProcessing: scope.resolveAudioProcessing, inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio,
        voiceBudgetCheck: scope.voiceBudgetCheck, sendVoiceV2: scope.sendVoiceV2, voiceBudgetCommit: scope.voiceBudgetCommit, verifyVoiceMessageSent: scope.verifyVoiceMessageSent,
        fileCfg: scope.fileCfg, resolveFilePathForOperator: scope.resolveFilePathForOperator, inspectSendFile: scope.inspectSendFile, sanitizeSendFileName: scope.sanitizeSendFileName,
        fileBudgetCheck: scope.fileBudgetCheck, sendFileV2: scope.sendFileV2, fileBudgetCommit: scope.fileBudgetCommit, verifyFileUploadedV2: scope.verifyFileUploadedV2, formatBytes: scope.formatBytes,
        basename: scope.path.basename,
      });
      const route = sendOperatorRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
  return false;
}

async function dispatchMediaSendAndMemeMake(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;

    // ── 语音发送（AI 通道：reserved2 + agent token，只能发自己那个会话） ────
    // ── 媒体外发族已搬出（src/console-routes-media-send.js）──────────────
    // 语音 / 文件 / 收藏表情 / 好恶账本 / 表情审美 / 画图 / 动图 / 发图 / 本地表情，共 11 个端点。
    // imageGenTimes、videoJobs 是共享 Map，必须按引用注入（模块内 new 会让限频与任务查询失效）。
    const mediaSendRoutes = scope.createMediaSendRoutes({
      sendJson, readBody, log: scope.log, appendActivity: scope.appendActivity, getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      groupBudgetSendError: scope.groupBudgetSendError, shouldBlockSilentReply: scope.shouldBlockSilentReply, tokenCanSendTo: scope.tokenCanSendTo, agentTokenOk: scope.agentTokenOk,
      v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, modeAllowed: scope.modeAllowed, allowed: scope.allowed,
      getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, resolveReplyTargetV2: scope.resolveReplyTargetV2, recordSentMessagesV2: scope.recordSentMessagesV2,
      voiceCfg: scope.voiceCfg, resolveSpeakEmotion: scope.resolveSpeakEmotion, resolveVoicePathForV2: scope.resolveVoicePathForV2, voiceBudgetCheck: scope.voiceBudgetCheck, sendVoiceForV2: scope.sendVoiceForV2, sendWakePromptV2: scope.sendWakePromptV2,
      fileCfg: scope.fileCfg, resolveFilePathForV2: scope.resolveFilePathForV2, inspectSendFile: scope.inspectSendFile, sanitizeSendFileName: scope.sanitizeSendFileName,
      fileBudgetCheck: scope.fileBudgetCheck, sendFileV2: scope.sendFileV2, fileBudgetCommit: scope.fileBudgetCommit, recordFileSentV2: scope.recordFileSentV2, verifyFileUploadedV2: scope.verifyFileUploadedV2,
      stickerEnabled: scope.stickerEnabled, resolveAtTargetV2: scope.resolveAtTargetV2, sendStickerV2: scope.sendStickerV2,
      tasteEnabled: scope.tasteEnabled, tasteCfg: scope.tasteCfg, tasteStore: scope.tasteStore, currentMemeTaste: scope.currentMemeTaste, loadMemeIndex: scope.loadMemeIndex,
      generateImageViaAgnes: scope.generateImageViaAgnes, resolveRefImageFromMessage: scope.resolveRefImageFromMessage, generateGifV2: scope.generateGifV2, generateVideoGifV2: scope.generateVideoGifV2,
      beginVideoGifJob: scope.beginVideoGifJob, videoJobs: scope.videoJobs, videoJobView: scope.videoJobView, imageGenTimes: scope.imageGenTimes,
      sendPhotoFileV2: scope.sendPhotoFileV2, deliverGeneratedImageV2: scope.deliverGeneratedImageV2, STATE_DIR: scope.STATE_DIR, groupImageGate: scope.groupImageGate,
      memeEnabled: scope.memeEnabled, pickSendMaxChars: scope.pickSendMaxChars, cleanOutbound: scope.cleanOutbound, sendBurstToQQ: scope.sendBurstToQQ, sendMemeV2: scope.sendMemeV2,
      inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio, ttsConfig: scope.ttsConfig, synthesize: scope.synthesize, cleanupSynth: scope.cleanupSynth, guardEgress: scope.guardEgress, parseSentiment: scope.parseSentiment, truncateText: scope.truncateText,
    });
    {
      const msRoute = mediaSendRoutes[`${req.method} ${url.pathname}`] || mediaSendRoutes[`* ${url.pathname}`];
      if (msRoute) { await msRoute({ req, url }); return true; }
    }

    // ── 造表情 + 收藏表情已搬出（src/console-routes-social-meme-make.js）──
    const socialMemeMakeRoutes = scope.createSocialMemeMakeRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getMode: () => scope.currentMode, groupBudgetSendError: scope.groupBudgetSendError,
      memeJobs: scope.memeJobs, pruneMemeJobs: scope.pruneMemeJobs, saveMemeJobs: scope.saveMemeJobs, runMemeJobV2: scope.runMemeJobV2,
      stickerEnabled: scope.stickerEnabled, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, collectStickerV2: scope.collectStickerV2,
      getCfg: () => scope.cfg, log: scope.log, appendActivity: scope.appendActivity,
    });
    {
      const mmRoute = socialMemeMakeRoutes[`${req.method} ${url.pathname}`];
      if (mmRoute) { await mmRoute({ req, url }); return true; }
    }
  return false;
}

async function dispatchStickerAdminAndEmotionConsole(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;


    // ── 本地表情库：浏览/检索（qq_list_memes）────────────────────────
    // 与 /api/socialV2/stickers（QQ 收藏表情）是两套独立资源，别混。
    // ── 本地表情库三端点已搬出（src/console-routes-social-memes.js）──────
    const socialMemeRoutes = scope.createSocialMemeRoutes({
      sendJson, readBody, memeEnabled: scope.memeEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      loadMemeIndex: scope.loadMemeIndex, pickMeme: scope.pickMeme, searchMemes: scope.searchMemes, memePublicView: scope.memePublicView, saveMemeV2: scope.saveMemeV2, fetchMemeV2: scope.fetchMemeV2,
      getCfg: () => scope.cfg, log: scope.log,
    });
    {
      const memeRoute = socialMemeRoutes[`${req.method} ${url.pathname}`];
      if (memeRoute) { await memeRoute({ req, url }); return true; }
    }


    // ── 语音库列表 + QQ 表情检索已搬出（src/console-routes-social-voice-face.js）──
    const socialVoiceFaceRoutes = scope.createSocialVoiceFaceRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      voiceCfg: scope.voiceCfg, listAudioFiles: scope.listAudioFiles, inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio, searchFaces: scope.searchFaces, getFaceTable: scope.getFaceTable,
    });
    {
      const vfRoute = socialVoiceFaceRoutes[`${req.method} ${url.pathname}`];
      if (vfRoute) { await vfRoute({ req, url }); return true; }
    }

    // 2026-12-14（第四十二刀）：管理端表情库四端点搬进 src/console-routes-stickers-admin.js。
    // stickerEntries / stickerSyncedAt / stickerStoreWritable 都是 let（会被整体重赋值/翻转），
    // 所以注入 getter 而不是值。
    const stickersAdminRoutes = scope.createStickersAdminRoutes({
      sendJson, readBody, getCfg: () => scope.cfg,
      syncStickerLibrary: scope.syncStickerLibrary, formatStickerList: scope.formatStickerList,
      getStickerEntries: () => scope.stickerEntries,
      getStickerSyncedAt: () => scope.stickerSyncedAt,
      getStickerStoreWritable: () => scope.stickerStoreWritable,
      applyStickerNoteV2: scope.applyStickerNoteV2, setStickerRemarkV2: scope.setStickerRemarkV2,
    });
    {
      const route = stickersAdminRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }

    // 2026-12-14（第四十三刀）：控制台情绪聚合（296 行只读）搬进 src/console-routes-emotion-console.js。
    // 两个 let 状态走 accessor：__peerResidualCache 会被模块**写回**（60s 缓存），只给 getter 会在
    // 严格模式下直接 TypeError；legacyBackendReady 只读但会随后端可用性变化。
    const emotionConsoleRoutes = scope.createEmotionConsoleRoutes({
      AFFINITY_HISTORY_FILE: scope.AFFINITY_HISTORY_FILE, AXIS_META: scope.AXIS_META, EMOTION_FILE: scope.EMOTION_FILE, SHARED_EMOTION_KEY: scope.SHARED_EMOTION_KEY, STATE_DIR: scope.STATE_DIR,
      cfg: scope.cfg, fs: scope.fs, path: scope.path, socialV2: scope.socialV2, legacyDb: scope.legacyDb,
      affinityShadow: scope.affinityShadow, affinityStore: scope.affinityStore, axesStore: scope.axesStore, axisSelfEval: scope.axisSelfEval, emotionShadow: scope.emotionShadow, peopleEmotion: scope.peopleEmotion, tierStore: scope.tierStore, tierVerifier: scope.tierVerifier,
      composeAttitudeScore: scope.composeAttitudeScore, intimacyCurrentOfV2: scope.intimacyCurrentOfV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, projectPeerEmotion: scope.projectPeerEmotion, rankAffinityRows: scope.rankAffinityRows,
      resolveAffinityConfig: scope.resolveAffinityConfig, resolveIntimacyEmotionConfig: scope.resolveIntimacyEmotionConfig, resolvePeerStateConfig: scope.resolvePeerStateConfig, resolveSemanticConfig: scope.resolveSemanticConfig, sendJson,
      get __peerResidualCache() { return scope.__peerResidualCache; },
      set __peerResidualCache(v) { scope.__peerResidualCache = v; },
      get legacyBackendReady() { return scope.legacyBackendReady; },
    });
    {
      const route = emotionConsoleRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
  return false;
}

async function dispatchWaitAndDiagnostics(scope, ctx) {
  const { readBody, req, res, sendJson, url } = ctx;

    // ── 管理端表情库四端点已搬出（src/console-routes-stickers-admin.js，第四十二刀）──
    if (await scope.createWaitRoute({ readBody, sendJson, tokenCanReadSession: scope.tokenCanReadSession, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, socialV2: scope.socialV2, getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, cfg: scope.cfg, canonicalV2Key: scope.canonicalV2Key, MAX_WAITS_PER_TURN_DEFAULT: scope.MAX_WAITS_PER_TURN_DEFAULT, turnWaitCounts: scope.turnWaitCounts, TURN_WAIT_COUNT_TTL_MS: scope.TURN_WAIT_COUNT_TTL_MS, logThrottled: scope.logThrottled, closingTools: scope.closingTools, activeWaits: scope.activeWaits, ACTIVE_WAIT_LEASE_MS: scope.ACTIVE_WAIT_LEASE_MS, suggestQuietMsV2: scope.suggestQuietMsV2, cancelReplyCheckV2: scope.cancelReplyCheckV2, isPrivateKey: scope.isPrivateKey, sleep: scope.sleep, currentMode: scope.currentMode, getCurrentMode: () => scope.currentMode, preSleepWaitMsV2: scope.preSleepWaitMsV2, preSleepWaitBlockedV2: scope.preSleepWaitBlockedV2, residentBudgetV2: scope.residentBudgetV2, saveSocialV2State: scope.saveSocialV2State, noteModelMessagesV2: scope.noteModelMessagesV2 })(req, url, res)) return true;
    // ── 诊断 / 转发 / 控制台账本族已搬出（src/console-routes-diagnostics.js）──
    const diagnosticsRoutes = scope.createDiagnosticsRoutes({
      sendJson, readBody, log: scope.log, getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, modeAllowed: scope.modeAllowed, allowed: scope.allowed,
      getFeedbackTimes: () => scope.feedbackTimes,
      readToolLog: scope.readToolLog, readFeedbackEntries: scope.readFeedbackEntries, appendFeedbackEntry: scope.appendFeedbackEntry,
      toolLogFile: scope.TOOL_LOG_FILE, feedbackFile: scope.FEEDBACK_FILE, atomicWriteJson: scope.atomicWriteJson,
      appendActivity: scope.appendActivity, truncateText: scope.truncateText,
      getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, resolveReplyInfo: scope.resolveReplyInfo, formatForwardResponse: scope.formatForwardResponse,
      botRaw: (action, params) => scope.bot.raw(action, params),
      botRequest: (action, params) => scope.bot.request(action, params),
      onebotHttpAction: scope.onebotHttpAction, seenForwardIds: scope.seenForwardIds, fetchMediaData: scope.fetchMediaData,
      tokenLedger: scope.tokenLedger, priceTable: scope.priceTable, readAccountState: scope.readAccountState,
      // balanceGuardReader 可能未声明（极早期路径），typeof 检查后传 undefined，
      // 模块内会退回 readAccountState 默认路径。
      balanceGuardReader: (typeof scope.balanceGuardReader === 'function') ? scope.balanceGuardReader : undefined,
    });
    {
      const diagRoute = diagnosticsRoutes[`${req.method} ${url.pathname}`];
      if (diagRoute) { await diagRoute({ req, url }); return true; }
      // /api/tokens/* 的未知子路径：仍按「控制台专用」处理（带 agent token 403，其余 404），
      // 与搬出前一致 —— 不能让 agent 从 404/403 的差异里嗅出哪些子路径存在。
      if (url.pathname.startsWith('/api/tokens/')) {
        if (req.headers['x-agent-token']) { sendJson({ ok: false, error: '该接口仅控制台可用' }, 403); return true; }
        sendJson({ ok: false, error: 'not found' }, 404);
        return true;
      }
    }
  return false;
}

export const socialDispatchers = [dispatchBridgeConfigAndTestSend, dispatchSocialLegacyAndV2Agent, dispatchSocialMediaAndSendOperator, dispatchMediaSendAndMemeMake, dispatchStickerAdminAndEmotionConsole, dispatchWaitAndDiagnostics];
