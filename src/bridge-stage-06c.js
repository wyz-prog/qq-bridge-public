import { AXIS_META, EXPERIENCE_SCOPE, QUOTA_PING_ENDPOINTS, RESOURCE_STATES, SELF_SECTIONS, SLANG_SEED_NOTICE, SLANG_SEED_URL, SLANG_STATUS, TOKEN_FORM_HTML, TOOL_REAL_NAME_LINE, acknowledgeMessagesV2, addEpisode, addExperience, addLearning, appendSceneDiary, applyRepetitionPenalty, applyRevise, applyYesterday, askDesire, availableDesires, bjDay, buildDayTimeline, buildOverviewBlock, buildRelationsGraph, buildResourceView, buildSlangContext, buildView, canArchiveSession, chatDayOf, checkDiaryQuotes, classifyResource, cleanupSynth, clearThrottleStreak, collectors, composeAttitudeScore, computeGapsV2, computeWakeSafetyV2, createAccountsClaimRoute, createAccountsOverviewRoute, createAlbumRoutes, createAutonomousRoutes, createBridgeConfigRoutes, createButlerRoutes, createConsoleAdminRoutes, createConsoleGatewayRoute, createConsoleRoutesSocialV2Agent, createDesire, createDiagnosticsRoutes, createDiaryRoutes, createEmotionConsoleRoutes, createEvolutionRoutes, createGatewayUsage, createInitialPromptRoutes, createKnowledgeRoutes, createLibraryRoutes, createMarkReadRoute, createMediaInspectRoutes, createMediaSendRoutes, createMemoryRoutes, createModelChainRoutes, createOwnerTodoRoutes, createProbeDetectRoutes, createPromptRoute, createRestartRoute, createRolePresetRoutes, createRuntimeStateRoutes, createSelfLedgerRoutes, createSendBurstRoute, createSendMessageRoute, createSentAckRoute, createSendOperatorRoutes, createRecallReactRoutes, createSocialActionDispatcher, createSendPokeRoute, createSendUnifiedRoutes, createSessionLifecycleRoutes, createSessionsRoutes, createSlangAdminRoutes, createSlangEntry, createSlangIdRoutes, createSlangRoutes, createSocialConfigRoute, createSocialLegacyRoutes, createSocialLifeRoutes, createSocialMediaRoutes, createSocialMemeMakeRoutes, createSocialMemeRoutes, createSocialReadRoutes, createSocialSelfwakeRoutes, createSocialStickerRoutes, createSocialStudyRoutes, createSocialVoiceFaceRoutes, createSocialWakeConfigRoute, createSocialWakeRoutes, createSocialWindowRoutes, createStateRoutes, createStickersAdminRoutes, createTestSendRoutes, createTraeCheckinRoutes, createTraeTasksRoute, createWaitRoute, createWhitelistRoutes, decayImpressions, decayTopics, decidePermission, deepAiLocalEndpoint, describeAudio, detectAbandon, detectEmotionEvents, detectFarewell, diarySceneOfKey, diaryTodaySH, disposeAllSync, drainProvenanceOutbox, editSelf, effectiveMaxItems, ensureGatewayKeys, estimateTokens, execFile, execFileSync, extractPresetPrefix, fillSeedMeaning, findCjkSpaceWarning, findLeaseByDesire, findSplitBoundaryWarning, formatBytes, formatForwardResponse, formatRemainingMs, formatStickerList, gaps, gatewayAuthOf, gatewayBodyError, gatewayChainOfAlias, gatewayRetryAllowed, gatewayRetryNote, gatewaySessionKeyOfRaw, getFaceTable, getImageDimensions, guardEgress, handleConsoleRouteChain, harvestThoughtsFromMemoryV2, hasMessageContent, initialPrompts, inspectAudio, intimacyCurrentOfV2, isImpressionDueForReinforcement, isPrivateKey, isPureCorrectionText, isSleepingConfigV2, isUpstreamBillingWall, keyHintFor, latestDiaryFile, lifeGaps, lifeStats, listAudioFiles, listChapters, listDayKeys, listEpisodes, listExperiences, listLearning, listOwnerTodo, listRefineBackups, listSceneDays, loadConstitution, loadExperiences, loadSelf, log, logThrottled, lookupSlangSeed, loomyCreditRowsForConsole, loomyTodayLocal, manualDirCommand, markExperienceNoInject, markOwnerTodoDone, mergeEvidence, mergeLocalUsage, mergeUsage, messageMediaStore, mimeFromBuffer, mimeFromUrl, modeAllowed, modelAppliedSessions, modelProviderQuarantine, modelTierCooldown, modelTierFailAt, modelTierQuarantine, msClassifyFailure, msPickKeys, msReport, muteStatusText, normalizeOwnerQQ, normalizeSpeakerIdsV2, noteModelMessagesV2, officeAceEndpoint, ofmGatewayKey, ofmGatewayV1Endpoint, openRecallWindow, ownerTodoView, parseCreditTable, parseCues, parseDesireText, parseSentiment, parseTargetKey, pending, pickBestVideoMedia, preSleepRemainingMs, presetPromptBlockers, presetPromptWarnings, projectPeerEmotion, proposeRevise, providerOf, publicSlangEntry, queryArchiveShards, queued, rankAffinityRows, readAccountState, readArtifact, readCredential, readDayUsage, readInjectStats, readPermissionQueue, readResourceSnapshot, readSceneDay, readThroughSeqV2, readToolLog, recallExperiences, recallLearning, recallLife, recentSceneDiary, recordDiaryProvenance, recordRequest, refineExperiences, reinforceMemory, rejectDiaryAttr, rejectGatewayBodyError, removeEpisode, removeExperience, removeLearning, removeSelf, renderPresetPromptYaml, renewTokenHintFor, reopenOwnerTodo, requestedReadThroughSeqV2, resolveAffinityConfig, resolveAudioProcessing, resolveConstitutionConfig, resolveEmotionConfig, resolveExperienceConfig, resolveForgetConfig, resolveIntimacyEmotionConfig, resolveLearningConfig, resolveLifeConfig, resolvePeerStateConfig, resolveReadDelayV2, resolveSemanticConfig, resolveViewConfig, roleCharStats, roleSectionReport, rollbackRefine, runLayeredRegression, safeFetchBuffer, sanitizeOutgoingBubbles, sanitizeRoleName, sanitizeSendFileName, searchFaces, searchSceneDiary, searchSlangSeed, seenForwardIds, setAnchor, setCapacity, slangSeedStats, snapshotOf, spawn, splitTraitText, sweepOwnerTodo, synthesize, tierHealth, tierQuotaStrikes, touchLife, truncateText, ttsConfig, unquoteJsonString, unreadNewerThanReplyV2, unwrap, videoJobView, videoMediaToImageParts, visionTiersOf, worldDir } from './bridge-imports-06c.js';
import { identityTokenPath, makeIdentityTokenReader, sameIdentityToken } from './identity/identity-token-lib.js';
import { appendQuotaEntry, describeQuota, identityQuotaPath, normalizeLimits, quotaStatus, readQuotaEntries } from './identity/identity-quota-lib.js';
import { appendGroupImageEntry, describeGroupImage, groupImagePath, groupImageStatus, normalizeGroupImage, readGroupImageEntries } from './identity/identity-group-image-lib.js';
import { describeSpeechElsewhere, noteSpeech, selfSpeechPath, speechElsewhere } from './self/self-speech-lib.js';
import { claim, describePresence, heartbeat as _heartbeat, presencePath, release as _release, whoIsThere } from './self/self-presence-lib.js';
// 纯判定搬出外壳（2026-12-22）：外壳里的函数测不到真覆盖，编码进 src/gateway/fail-classify.js 与 src/identity/token-equal.js。
import { createGatewayFailureClassifier } from './gateway/fail-classify.js';
import { createTokenEqual } from './identity/token-equal.js';
// 阶段函数：runStage06c（原 D:/qq-bridge-split/src/bridge-stage-06.js L268~L968，共 701 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage06c(__ctx) {
  const { scope } = __ctx;
function startConsoleServer() {
    let createConsoleRoutesSocialV2AgentImpl = null;
    const port = scope.cfg.consolePort ?? 3100;
    // 控制台鉴权：优先用 config.consoleToken，未配置则自动生成并持久化，不再默认无鉴权。
    // 使用 let 以便控制台内手动修改令牌后热更新。
    const configuredToken = String(scope.cfg.consoleToken ?? '').trim();
    const tokenValid = configuredToken.length >= 16 && configuredToken.length <= 128 && /^[A-Za-z0-9_-]+$/.test(configuredToken);
    let consoleToken = tokenValid ? configuredToken : scope.loadOrCreateConsoleToken();
    // 令牌必须非空才继续。下面鉴权处原来的写法是「令牌为空 ⇒ return true（放行）」，
    // 注释写着"启动时已自动生成并持久化"—— 等于承认那一行不可达，可它是一条**失败开放**的分支：
    // 一旦真的空了（写盘异常被吞、以后新增"关闭鉴权"之类的配置），控制台上那些
    // 改配置 / 发消息 / 读聊天记录的接口会变成完全免鉴权，而 Host 白名单只挡跨机访问、
    // 挡不住本机进程。这里改成失败关闭：宁可启动时报错，也不要静默开着一个无鉴权的管理 API。
    if (!consoleToken) throw new Error('控制台令牌为空：拒绝以无鉴权方式启动控制台 API');
    if (!tokenValid && configuredToken) log(`控制台 config.consoleToken 长度/字符不合法，已忽略并回退到自动生成令牌`);
    if (!configuredToken) log(`控制台未配置 consoleToken，已自动生成：${String(consoleToken).slice(0, 6)}…（完整值保存在 state/console-token）`);
    // 二代会话级隔离：MCP 工具调用时若带 x-agent-token，则必须匹配该会话的 agentToken。
    // 控制台/管理端请求不带此头，仍走 consoleToken 管理通道。
    //
    // 定长比较：会话令牌同样是凭据，`===` 会在首个不同字符处短路，本机进程理论上
    // 可用响应时延逐字节试探。与控制台令牌（见下方 timingSafeEqual）保持一致。
    // 定长比较住在 src/identity/token-equal.js（测试可真 import，覆盖记在真文件上）。
    const tokenEq = createTokenEqual(scope.crypto);
    /**
     * 会话绑定校验：**只认当前这一代令牌**（严格）。
     *
     * 2026-11-16 修正：这里原来还会放行「退役令牌宽限期」里的旧令牌，而本函数被 20+ 个
     * /api/socialV2/* 端点直接用来做会话绑定 —— 等于退役之后旧令牌仍能读未读、推进水位、
     * 设置唤醒配置、暴露新到达，正是测试 test-token-economy 明确禁止的行为
     * （「an in-flight wait cannot authorize new messages after its session token is retired」）。
     * 宽限期的本意只是让**在途 MCP 工具调用**不立刻 403，那条路走的是集中关卡
     * （见下方 x-agent-call 关卡里的 agentTokenInGrace），不是逐端点的会话绑定。
     */
    const agentTokenOk = (key, token) => {
      const canonical = scope.canonicalV2Key(key);
      const st = scope.socialV2.conversations.get(canonical ?? key);
      return !!st && !!st.agentToken && tokenEq(token, st.agentToken);
    };
    /**
     * 令牌是否匹配**任意**一个活跃二代会话。
     *
     * 用途是集中式纵深防御（见下方 x-agent-call 关卡）：各端点自己那套
     * `if (x-agent-token && !agentTokenOk(key, token))` 把关的是「这个令牌能不能动这个
     * 会话」；这里把关的是「这到底是不是一次智能体调用」。两层都需要，因为前者在
     * 端点漏写时会整个失效。
     */
    const isLiveAgentToken = (token) => {
      if (typeof token !== 'string' || !token) return false;
      for (const st of scope.socialV2.conversations.values()) {
        if (st?.agentToken && tokenEq(token, st.agentToken)) return true;
      }
      // 退役令牌在这里**不放行**（2026-11-16）：本函数是「跨会话只读/主动发送」的授权依据，
      // 放行宽限期旧令牌等于让一个已退役的回合继续读别的会话、推进跨会话水位。
      // 在途工具调用的宽限只保留在集中关卡（x-agent-call）那一条路上。
      return false;
    };
    // ── 身份票（2026-12-19）：一张票绑人，不绑窗口 ─────────────────────────────
    // 由来：她在家里想接群里的话，18:16 的原话是「这个群的令牌我手上没有，从家里发不出去」。
    // 会话票按窗口签发（bridge-get-social-v2-state.js），家会话不是二代会话，永远没有票——
    // 这不是她不会用工具，是这张票在物理上不存在。所以补一张只认「她本人」的票。
    // 边界（三条，缺一不可）：①只对 config.allow 白名单生效；②仍要过当前模式的准入；
    // ③每一发都记配额账。票只回答「是不是她」，能发多少由配额回答，白名单一分都不放宽。
    const identityTokenFile = identityTokenPath(scope.STATE_DIR);
    const identityQuotaFile = identityQuotaPath(scope.STATE_DIR);
    const readIdentityToken = makeIdentityTokenReader(identityTokenFile);
    // 一张嘴（2026-12-19）：同一个她刚在 A 处说完，12 秒内不在 B 处开口。
    // 只记一个时间戳，不用锁——锁会卡死，冷却最多多等十几秒。
    const selfSpeechFile = selfSpeechPath(scope.STATE_DIR);
    // 她在哪儿：说一句话就等于她此刻站在这儿。别的窗口要开口，先看这里有没有人。
    const selfPresenceFile = presencePath(scope.STATE_DIR);
    const identityTokenOk = (token) => sameIdentityToken(token, readIdentityToken());
    // ── 群主动发图的冷却闸（2026-12-26）────────────────────────────────────────
    // 身份票本来就能进群（`identityTargetAllowed` 认 group|private），只是没人给群发图设闸。
    // 两道：群主授权位（groupImage.groups 显式列群）+ 每群 cooldownMs 一张，默认关。
    // 本群令牌发的图属被动回复，不受此闸（判据在 groupImageStatus 里）。
    const groupImageFile = groupImagePath(scope.STATE_DIR);
    const groupImageGate = (key, token) => {
      const cfg = normalizeGroupImage(scope.cfg?.identity?.groupImage);
      const tokenIsLocal = !!token && agentTokenOk(key, token);
      const status = groupImageStatus({
        entries: readGroupImageEntries(groupImageFile, Date.now(), cfg.cooldownMs),
        key,
        now: Date.now(),
        cfg,
        tokenIsLocal
      });
      // 记不记账由 status.record 给（= allowed && !tokenIsLocal），不在这里重拼判据。
      if (status.record) appendGroupImageEntry(groupImageFile, key, Date.now());
      return { ok: status.allowed, reason: describeGroupImage(status) };
    };
    const identityLimits = () => normalizeLimits(scope.cfg?.identity?.limits ?? {});
    const identityQuotaStatus = (key, now = Date.now()) => quotaStatus({
      entries: readQuotaEntries(identityQuotaFile, now),
      key,
      now,
      limits: identityLimits()
    });
    /** 身份票能不能动这个 key：白名单 + 模式准入。票是人的，场所仍要一个个判。 */
    const identityTargetAllowed = (key) => {
      const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
      if (!m) return false;
      const id = Number(m[2]);
      if (!Number.isFinite(id) || id <= 0) return false;
      if (!scope.allowed(m[1], id, scope.cfg)) return false;
      return scope.isSessionAllowedInCurrentMode(key);
    };
    /**
     * 令牌 → 它所属的会话 key（反查）。
     *
     * 唯一用途是生成报错：模型把 key 填错时，得告诉它「你其实是这个会话的」，
     * 而不是甩一句「agent token 无效」让它去折腾令牌（2026-11-12 事故）。
     * 定长比较，和 agentTokenOk 同口径。
     */
    const findKeyByAgentToken = (token) => {
      if (typeof token !== 'string' || !token) return null;
      for (const [k, st] of scope.socialV2.conversations) {
        if (st?.agentToken && tokenEq(token, st.agentToken)) return k;
      }
      return null;
    };
    /**
     * 主动发起通道（2026-10-25，老大要求「让小鲸鱼能主动找人」）。
     *
     * 问题：会话令牌是按会话签发的。一个从没跟她说过话的好友没有会话、没有令牌，
     * 用当前会话的令牌去发必然 `agent token 无效` —— 她永远发不出第一条私聊，
     * 哪怕对方已经在 allow.private 里。
     *
     * 这里额外允许一种组合：**持有一个活跃会话的合法令牌**，去给**白名单内的私聊目标**发消息。
     *
     * 四道边界，缺一不可：
     *   1. 令牌必须真的属于某个活跃二代会话（isLiveAgentToken），不是任意字符串；
     *   2. 只放开 private —— 群聊主动开口容易变成刷屏，仍按原规则（只在该群被唤醒时发言）；
     *   3. 目标必须命中 allow.private（这里判一次，调用点的 modeAllowed / v2SessionAllowed 再判一次；
     *      纵深防御，任何调用点漏判都不会退化成"能发给白名单外的人"）；
     *   4. 调用点仍会过 v2ToolEnabled / 静默模式 / 群预算等既有闸门。
     *
     * 风险口径：这条通道唯一新增的能力就是"给白名单内的人发第一条消息"。若当前会话被
     * prompt injection 攻破，攻击者能借它给白名单里的人发消息 —— 白名单是这道风险的最终
     * 边界，所以宁可放宽令牌作用域，也绝不放宽白名单。
     */
    const tokenCanSendTo = (key, token) => {
      if (agentTokenOk(key, token)) return true;
      // 身份票：白名单 + 模式准入 + 配额。放行才记账；被拦不记（发错一次不该扣额度）。
      if (identityTokenOk(token)) {
        if (!identityTargetAllowed(key)) return false;
        const status = identityQuotaStatus(key);
        if (!status.allowed) {
          log(`[identity] ${key} 配额挡住：${describeQuota(status)}`);
          return false;
        }
        appendQuotaEntry(identityQuotaFile, key, Date.now());
        log(`[identity] 身份票放行 ${key}（本小时 ${status.used.channelHour + 1}/${status.limits.perChannelPerHour}，今日 ${status.used.channelDay + 1}/${status.limits.perChannelPerDay}）`);
        return true;
      }
      // 2026-11-16 复核：只放开 private。这里曾把 key 正则放宽成「群聊或私聊」两种都放行，
      // 于是私聊里的活跃令牌可以给**任意白名单群**主动发言 —— 与下面第 2 条边界和
      // test-proactive-send ⑦（白名单群 + 别的会话令牌必须拒绝）直接冲突，
      // 等于把"群聊只在被唤醒时发言"的刷屏保护悄悄拆了。群聊仍只认本群会话令牌。
      const m = /^private:(\d+)$/.exec(String(key ?? '').trim());
      if (!m) return false;
      if (!isLiveAgentToken(token)) return false;
      const id = Number(m[1]);
      if (!Number.isFinite(id) || id <= 0 || !scope.allowed('private', id, scope.cfg)) return false;
      log(`[proactive] 跨会话发送 ${key}（使用其它活跃会话的令牌，目标在白名单内）`);
      return true;
    };
    /**
     * 跨会话**只读**：持有任一活跃会话的合法令牌，就能查看白名单内任意会话的内容。
     *
     * 2026-10-29 加（老大原话：「我跟私聊说让他去群里看看他好像做不到」）。
     * 根因不是她不想去，而是工具链上根本没有这条路：令牌按会话签发，
     * 私聊令牌去打 `/api/socialV2/recent?key=group:xxx` 一律 403「agent token 无效」，
     * 而 reserved2 又不注册 `qq_list_groups` / `qq_get_group_history` ——
     * 结果就是「能盲发、不能看」，只能靠老大手打群号。
     *
     * 三道边界（与发送通道同口径，宁可窄不可宽）：
     *   1. 令牌必须真的属于某个活跃二代会话（isLiveAgentToken）；
     *   2. 目标必须命中 allow.groups / allow.private 白名单（allowed()）；
     *   3. 目标必须仍在当前模式的准入范围内（isSessionAllowedInCurrentMode）。
     * 只读 = 不推进对方会话的已读水位（见端点里的 isCrossSessionUse 分支），
     * 否则私聊里瞄一眼群，会把群那边的心跳水位推走，群里她反而漏消息。
     */
    const tokenCanReadSession = (key, token) => {
      if (agentTokenOk(key, token)) return true;
      // 身份票只读：白名单内想看哪儿看哪儿。isCrossSessionUse 会把它判成「跨会话」，
      // 于是不推进对方已读水位——从家里瞄一眼群，不能把群那边的心跳水位带走。
      if (identityTokenOk(token)) return identityTargetAllowed(key);
      if (!isLiveAgentToken(token)) return false;
      const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
      if (!m) return false;
      const id = Number(m[2]);
      if (!Number.isFinite(id) || id <= 0 || !scope.allowed(m[1], id, scope.cfg)) return false;
      return scope.isSessionAllowedInCurrentMode(key);
    };
    // 是否「拿着别人家的令牌看这家」：只读时不能推水位。
    const isCrossSessionUse = (key, token) => !!token && !agentTokenOk(key, token) && tokenCanReadSession(key, token);
    // 二代会话工具必须仍命中当前模式的白名单/准入；避免白名单移除后旧 agentToken 继续读状态。
    const v2SessionAllowed = scope.isSessionAllowedInCurrentMode;
    // 活视图：给 console-route-table.js 用的外层作用域（getter/setter 保证引用不老化）。
    let consoleScopeView = null;
    function getConsoleScopeView() {
      if (!consoleScopeView) {
        consoleScopeView = {
        ACTIVE_WAIT_LEASE_MS: scope.ACTIVE_WAIT_LEASE_MS, ACTIVITY_LOG: scope.ACTIVITY_LOG, AFFINITY_HISTORY_FILE: scope.AFFINITY_HISTORY_FILE, AXIS_META: AXIS_META, CONVERSATION_TOKENS: scope.CONVERSATION_TOKENS, CREDIT_SNAPSHOT_FILE: scope.CREDIT_SNAPSHOT_FILE, DAILY_BRIEF_FILE: scope.DAILY_BRIEF_FILE,
        DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, EMOTION_FILE: scope.EMOTION_FILE, EXPERIENCE_SCOPE: EXPERIENCE_SCOPE, FEEDBACK_FILE: scope.FEEDBACK_FILE, KB_GATE_SCRIPT: scope.KB_GATE_SCRIPT, KNOWN_AGENT_TOKENS: scope.KNOWN_AGENT_TOKENS, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES, MAX_MEDIA_PIXELS: scope.MAX_MEDIA_PIXELS,
        MAX_WAITS_PER_TURN_DEFAULT: scope.MAX_WAITS_PER_TURN_DEFAULT, MODEL_CHAIN_STATE_PATH: scope.MODEL_CHAIN_STATE_PATH, PRESET_BACKUP_DIR: scope.PRESET_BACKUP_DIR, PRESET_NAMES: scope.PRESET_NAMES, QUOTA_MONITOR_PATH: scope.QUOTA_MONITOR_PATH, REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT,
        REASONING_EFFORT_OPTIONS: scope.REASONING_EFFORT_OPTIONS, RESOURCE_STATES: RESOURCE_STATES, ROLE_CONTENT_MAX_BYTES: scope.ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX: scope.ROLE_NAME_MAX, ROOT: scope.ROOT, SELF_SECTIONS: SELF_SECTIONS, SHARED_EMOTION_KEY: scope.SHARED_EMOTION_KEY, SLANG_ARCHIVE_DIR: scope.SLANG_ARCHIVE_DIR,
        SLANG_SEED_NOTICE: SLANG_SEED_NOTICE, SLANG_SEED_URL: SLANG_SEED_URL, SLANG_STATUS: SLANG_STATUS, SOCIAL_V2_FILE: scope.SOCIAL_V2_FILE, STATE_DIR: scope.STATE_DIR, TOKEN_USAGE_FILE: scope.TOKEN_USAGE_FILE, TOOL_LOG_FILE: scope.TOOL_LOG_FILE, TOOL_REAL_NAME_LINE: TOOL_REAL_NAME_LINE,
        TURN_WAIT_COUNT_TTL_MS: scope.TURN_WAIT_COUNT_TTL_MS, VALID_MODES: scope.VALID_MODES, __dirname: scope.__dirname,
        get __peerResidualCache() { return scope.__peerResidualCache; }, set __peerResidualCache(v) { scope.__peerResidualCache = v; }, accountsOverviewState: scope.accountsOverviewState,
        acknowledgeMessagesV2: acknowledgeMessagesV2, activeWaits: scope.activeWaits, addEpisode: addEpisode, addExperience: addExperience, addLearning: addLearning, affinityShadow: scope.affinityShadow, affinityStore: scope.affinityStore, agentTokenOk, allowSlangSubmit: scope.allowSlangSubmit,
        allowed: scope.allowed, api: scope.api, appendActivity: scope.appendActivity, appendFeedbackEntry: scope.appendFeedbackEntry, appendMemoryV2: scope.appendMemoryV2, appendSceneDiary: appendSceneDiary, applyRepeatGuardV2: scope.applyRepeatGuardV2, applyRevise: applyRevise, applyRoleInjectLimit: scope.applyRoleInjectLimit,
        applyStickerNoteV2: scope.applyStickerNoteV2, applyYesterday: applyYesterday, askDesire: askDesire, assertGroupMember: scope.assertGroupMember, atomicWriteJson: scope.atomicWriteJson, atomicWriteText: scope.atomicWriteText, autoRememberViewed: scope.autoRememberViewed, availableDesires: availableDesires,
        axesStore: scope.axesStore, axisSelfEval: scope.axisSelfEval, backupPresetFile: scope.backupPresetFile, balanceGuardReader: scope.balanceGuardReader, beginVideoGifJob: scope.beginVideoGifJob, bjDay: bjDay, bot: scope.bot, buildDayTimeline: buildDayTimeline, buildMemeContext: scope.buildMemeContext,
        buildOverviewBlock: buildOverviewBlock, buildRelationsGraph: buildRelationsGraph, buildResourceView: buildResourceView, buildSdkOutSegments: scope.buildSdkOutSegments, buildSlangContext: buildSlangContext, buildTasteLine: scope.buildTasteLine, buildView: buildView, busyReasonV2: scope.busyReasonV2,
        cacheModelMedia: scope.cacheModelMedia, canArchiveSession: canArchiveSession, cancelAllSocialTimers: scope.cancelAllSocialTimers, cancelPendingEntry: scope.cancelPendingEntry, cancelReplyCheckV2: scope.cancelReplyCheckV2, cancelSocialTimers: scope.cancelSocialTimers, canonicalV2Key: scope.canonicalV2Key,
        captureSendGuard: scope.captureSendGuard, cfg: scope.cfg, chainRate: scope.chainRate, chatDayOf: chatDayOf, checkDiaryQuotes: checkDiaryQuotes, classifyResource: classifyResource, cleanOutbound: scope.cleanOutbound, cleanupSocialForModeChange: scope.cleanupSocialForModeChange, cleanupSynth: cleanupSynth,
        clearAllPendingWakeLeases: scope.clearAllPendingWakeLeases, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, clearSocialV2Timers: scope.clearSocialV2Timers,
        get closedAgentPreset() { return scope.closedAgentPreset; }, set closedAgentPreset(v) { scope.closedAgentPreset = v; }, closingTools: scope.closingTools, collectStickerV2: scope.collectStickerV2,
        collectors: collectors, composeAttitudeScore: composeAttitudeScore, computeGapsV2: computeGapsV2, computeWakeSafetyV2: computeWakeSafetyV2, concurrencySnapshot: scope.concurrencySnapshot, confirmedSlangListV2: scope.confirmedSlangListV2,
        get consoleToken() { return consoleToken; }, set consoleToken(v) { consoleToken = v; }, createAccountsClaimRoute: createAccountsClaimRoute,
        createAccountsOverviewRoute: createAccountsOverviewRoute, createAlbumRoutes: createAlbumRoutes, createAutonomousRoutes: createAutonomousRoutes, createBridgeConfigRoutes: createBridgeConfigRoutes, createButlerRoutes: createButlerRoutes,
        createConsoleAdminRoutes: createConsoleAdminRoutes, createConsoleRoutesSocialV2Agent: createConsoleRoutesSocialV2Agent,
        get createConsoleRoutesSocialV2AgentImpl() { return createConsoleRoutesSocialV2AgentImpl; }, set createConsoleRoutesSocialV2AgentImpl(v) { createConsoleRoutesSocialV2AgentImpl = v; },
        createDesire: createDesire, createDiagnosticsRoutes: createDiagnosticsRoutes, createDiaryRoutes: createDiaryRoutes, createEmotionConsoleRoutes: createEmotionConsoleRoutes, createEvolutionRoutes: createEvolutionRoutes, createInitialPromptRoutes: createInitialPromptRoutes,
        createKnowledgeRoutes: createKnowledgeRoutes, createLibraryRoutes: createLibraryRoutes, createMarkReadRoute: createMarkReadRoute, createMediaInspectRoutes: createMediaInspectRoutes, createMediaSendRoutes: createMediaSendRoutes, createMemoryRoutes: createMemoryRoutes,
        createModelChainRoutes: createModelChainRoutes, createOwnerTodoRoutes: createOwnerTodoRoutes, createProbeDetectRoutes: createProbeDetectRoutes, createPromptRoute: createPromptRoute, createRestartRoute: createRestartRoute, createRolePresetRoutes: createRolePresetRoutes,
        createRuntimeStateRoutes: createRuntimeStateRoutes, createSelfLedgerRoutes: createSelfLedgerRoutes, createSendBurstRoute: createSendBurstRoute, createSendMessageRoute: createSendMessageRoute, createSentAckRoute: createSentAckRoute, createSendOperatorRoutes: createSendOperatorRoutes,
        createSendPokeRoute: createSendPokeRoute, createSocialActionDispatcher: createSocialActionDispatcher, createRecallReactRoutes: createRecallReactRoutes, createSendUnifiedRoutes: createSendUnifiedRoutes, createSessionLifecycleRoutes: createSessionLifecycleRoutes, createSessionsRoutes: createSessionsRoutes, createSlangAdminRoutes: createSlangAdminRoutes, createSlangEntry: createSlangEntry,
        createSlangIdRoutes: createSlangIdRoutes, createSlangRoutes: createSlangRoutes, createSocialConfigRoute: createSocialConfigRoute, createSocialLegacyRoutes: createSocialLegacyRoutes, createSocialLifeRoutes: createSocialLifeRoutes, createSocialMediaRoutes: createSocialMediaRoutes,
        createSocialMemeMakeRoutes: createSocialMemeMakeRoutes, createSocialMemeRoutes: createSocialMemeRoutes, createSocialReadRoutes: createSocialReadRoutes, createSocialSelfwakeRoutes: createSocialSelfwakeRoutes, createSocialStickerRoutes: createSocialStickerRoutes,
        createSocialStudyRoutes: createSocialStudyRoutes, createSocialVoiceFaceRoutes: createSocialVoiceFaceRoutes, createSocialWakeConfigRoute: createSocialWakeConfigRoute, createSocialWakeRoutes: createSocialWakeRoutes, createSocialWindowRoutes: createSocialWindowRoutes,
        createStateRoutes: createStateRoutes, createStickersAdminRoutes: createStickersAdminRoutes, createTestSendRoutes: createTestSendRoutes, createTraeCheckinRoutes: createTraeCheckinRoutes, createTraeTasksRoute: createTraeTasksRoute, createWaitRoute: createWaitRoute,
        createWhitelistRoutes: createWhitelistRoutes, currentMemeTaste: scope.currentMemeTaste, get currentMode() { return scope.currentMode; }, set currentMode(v) { scope.currentMode = v; }, currentRoleHint: scope.currentRoleHint,
        currentRoleHintV2: scope.currentRoleHintV2, get dailyBriefRebuildAt() { return scope.dailyBriefRebuildAt; }, set dailyBriefRebuildAt(v) { scope.dailyBriefRebuildAt = v; },
        decayImpressions: decayImpressions, decayTopics: decayTopics, decidePermission: decidePermission, deliverGeneratedImageV2: scope.deliverGeneratedImageV2, deliverPrompt: scope.deliverPrompt, describeAudio: describeAudio, describePreSleepBlock: scope.describePreSleepBlock, detectAbandon: detectAbandon,
        detectEmotionEvents: detectEmotionEvents, detectFarewell: detectFarewell, diarySceneOfKey: diarySceneOfKey, diaryTodaySH: diaryTodaySH, disposeAllSync: disposeAllSync, drainAllPromptQueues: scope.drainAllPromptQueues, drainPromptQueue: scope.drainPromptQueue,
        drainProvenanceOutbox: drainProvenanceOutbox, dropPendingWakeKey: scope.dropPendingWakeKey, get dshReady() { return scope.dshReady; }, set dshReady(v) { scope.dshReady = v; }, editSelf: editSelf,
        effectiveMaxItems: effectiveMaxItems, emotionKeyOf: scope.emotionKeyOf, emotionProactiveFactorV2: scope.emotionProactiveFactorV2, emotionShadow: scope.emotionShadow, emotionStore: scope.emotionStore, ensureSession: scope.ensureSession, ensureWakeableV2: scope.ensureWakeableV2, enterActive: scope.enterActive,
        execFile: execFile, execFileSync: execFileSync, extractPresetPrefix: extractPresetPrefix, feedbackTimes: scope.feedbackTimes, fetchMediaData: scope.fetchMediaData, fetchMemeV2: scope.fetchMemeV2, fetchModelCatalog: scope.fetchModelCatalog, fileBudgetCheck: scope.fileBudgetCheck,
        fileBudgetCommit: scope.fileBudgetCommit, fileCfg: scope.fileCfg, fillSeedMeaning: fillSeedMeaning, findCjkSpaceWarning: findCjkSpaceWarning, findKeyByAgentToken, findLeaseByDesire: findLeaseByDesire, findMessageMedia: scope.findMessageMedia,
        findSplitBoundaryWarning: findSplitBoundaryWarning, flushButlerNotification: scope.flushButlerNotification, flushSummaries: scope.flushSummaries, forgetAgentToken: scope.forgetAgentToken, formatBytes: formatBytes, formatForwardResponse: formatForwardResponse, formatMemoryV2: scope.formatMemoryV2,
        formatParticipationV2: scope.formatParticipationV2, formatRemainingMs: formatRemainingMs, formatStickerList: formatStickerList, fs: scope.fs, gaps: gaps, generateGifV2: scope.generateGifV2, generateImageViaAgnes: scope.generateImageViaAgnes, generateVideoGifV2: scope.generateVideoGifV2,
        getFaceTable: getFaceTable, getGuardian: scope.getGuardian, getImageDimensions: getImageDimensions, getRaccoonUsage: scope.getRaccoonUsage, getSocialV2State: scope.getSocialV2State, getStickerImageData: scope.getStickerImageData, groupBudgetSendError: scope.groupBudgetSendError, guardEgress: guardEgress,
        hardenStateDirAcl: scope.hardenStateDirAcl, harvestThoughtsFromMemoryV2: harvestThoughtsFromMemoryV2, hasRealInflightV2: scope.hasRealInflightV2, healthSnapshot: scope.healthSnapshot, imageGenTimes: scope.imageGenTimes, initialPromptMaxChars: scope.initialPromptMaxChars, initialPrompts: initialPrompts,
        get initialPromptsWritable() { return scope.initialPromptsWritable; }, set initialPromptsWritable(v) { scope.initialPromptsWritable = v; }, inspectAudio: inspectAudio,
        inspectSendFile: scope.inspectSendFile, installedPresetYaml: scope.installedPresetYaml, intimacyCurrentOfV2: intimacyCurrentOfV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession, isConversationBusyV2: scope.isConversationBusyV2,
        isCrossSessionUse, isImpressionDueForReinforcement: isImpressionDueForReinforcement, isOwnPrivateKey: scope.isOwnPrivateKey, isOwnerPrivateKey: scope.isOwnerPrivateKey, isPrivateKey: isPrivateKey, isPureCorrectionText: isPureCorrectionText,
        isSleepingConfigV2: isSleepingConfigV2, isTierBlocked: scope.isTierBlocked, knownPresetName: scope.knownPresetName,
        get lastForcedAgentStickerSync() { return scope.lastForcedAgentStickerSync; }, set lastForcedAgentStickerSync(v) { scope.lastForcedAgentStickerSync = v; },
        get lastMode() { return scope.lastMode; }, set lastMode(v) { scope.lastMode = v; }, latestDiaryFile: latestDiaryFile, leaveActive: scope.leaveActive,
        get legacyBackendReady() { return scope.legacyBackendReady; }, set legacyBackendReady(v) { scope.legacyBackendReady = v; }, legacyDb: scope.legacyDb, lifeGaps: lifeGaps,
        lifeStats: lifeStats, lingxiPluginAction: scope.lingxiPluginAction, listAudioFiles: listAudioFiles, listChapters: listChapters, listDayKeys: listDayKeys, listEpisodes: listEpisodes, listExperiences: listExperiences, listLearning: listLearning, listOwnerTodo: listOwnerTodo,
        listPresetBackups: scope.listPresetBackups, listRefineBackups: listRefineBackups, listSceneDays: listSceneDays, loadConstitution: loadConstitution, loadExperiences: loadExperiences, loadLibraryIndex: scope.loadLibraryIndex, loadMemeIndex: scope.loadMemeIndex, loadSelf: loadSelf, log: log,
        logThrottled: logThrottled, lookupSlangSeed: lookupSlangSeed, loomyCreditRowsForConsole: loomyCreditRowsForConsole, loomyTodayLocal: loomyTodayLocal, manualDirCommand: manualDirCommand, markExperienceNoInject: markExperienceNoInject, markOwnerTodoDone: markOwnerTodoDone,
        markReadCalledKeys: scope.markReadCalledKeys, markRetiredSessionTitle: scope.markRetiredSessionTitle, memeEnabled: scope.memeEnabled, memeJobs: scope.memeJobs, memePublicView: scope.memePublicView, mergeEvidence: mergeEvidence, mergeLocalUsage: mergeLocalUsage, mergeUsage: mergeUsage,
        messageMediaStore: messageMediaStore, mimeFromBuffer: mimeFromBuffer, mimeFromUrl: mimeFromUrl, modeAllowed: modeAllowed, modelAppliedSessions: modelAppliedSessions, modelCatalogErrorLogged: scope.modelCatalogErrorLogged,
        get modelCatalogInFlight() { return scope.modelCatalogInFlight; }, set modelCatalogInFlight(v) { scope.modelCatalogInFlight = v; }, modelChainIndexOf: scope.modelChainIndexOf,
        modelPickerSnapshot: scope.modelPickerSnapshot, modelProviderQuarantine: modelProviderQuarantine,
        get modelSelectionEpoch() { return scope.modelSelectionEpoch; }, set modelSelectionEpoch(v) { scope.modelSelectionEpoch = v; }, modelTierCooldown: modelTierCooldown,
        modelTierFailAt: modelTierFailAt, modelTierQuarantine: modelTierQuarantine, muteStatusText: muteStatusText, normalizeModeInput: scope.normalizeModeInput, normalizeOwnerQQ: normalizeOwnerQQ, normalizeReasoningEffort: scope.normalizeReasoningEffort, normalizeSpeakerIdsV2: normalizeSpeakerIdsV2,
        noteModelMessagesV2: noteModelMessagesV2, oldestPendingWakeAtV2: scope.oldestPendingWakeAtV2, onebotHttpAction: scope.onebotHttpAction, openRecallWindow: openRecallWindow, os: scope.os, ownerTodoView: ownerTodoView, parseCreditTable: parseCreditTable, parseCues: parseCues,
        parseDesireText: parseDesireText, parseSentiment: parseSentiment, parseTargetKey: parseTargetKey, path: scope.path, pending: pending, pendingSendToolCalls: scope.pendingSendToolCalls, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeMaxWaitMs: scope.pendingWakeMaxWaitMs,
        pendingWakeSince: scope.pendingWakeSince, pendingWakeStats: scope.pendingWakeStats, peopleEmotion: scope.peopleEmotion, pickBestVideoMedia: pickBestVideoMedia, pickMeme: scope.pickMeme, pickSendMaxChars: scope.pickSendMaxChars, pickWakeTriggersV2: scope.pickWakeTriggersV2, preSleepRemainingMs: preSleepRemainingMs,
        preSleepWaitBlockedV2: scope.preSleepWaitBlockedV2, preSleepWaitMsV2: scope.preSleepWaitMsV2, presetPromptBlockers: presetPromptBlockers, presetPromptWarnings: presetPromptWarnings, presetSourceYaml: scope.presetSourceYaml, presetStatus: scope.presetStatus, priceTable: scope.priceTable,
        projectPeerEmotion: projectPeerEmotion, proposeRevise: proposeRevise, providerOf: providerOf, pruneMemeJobs: scope.pruneMemeJobs, publicSlangEntry: publicSlangEntry, queryArchiveShards: queryArchiveShards, queueSlangTask: scope.queueSlangTask, queued: queued, queuedHintAt: scope.queuedHintAt,
        rankAffinityRows: rankAffinityRows, readAccountState: readAccountState, readActivityTail: scope.readActivityTail, readArtifact: readArtifact, readConfigObject: scope.readConfigObject, readCredential: readCredential, readDayUsage: readDayUsage, readFeedbackEntries: scope.readFeedbackEntries,
        readInjectStats: readInjectStats, readJsonSafe: scope.readJsonSafe, readLingxiAuto: scope.readLingxiAuto, readPermissionQueue: readPermissionQueue, readPresetPromptText: scope.readPresetPromptText, readResourceSnapshot: readResourceSnapshot, readRoleContent: scope.readRoleContent,
        readRoleState: scope.readRoleState, readSceneDay: readSceneDay, readThroughSeqV2: readThroughSeqV2, readToolLog: readToolLog, recallExperiences: recallExperiences, recallLearning: recallLearning, recallLife: recallLife, recentSceneDiary: recentSceneDiary,
        reconcileSessionPolicies: scope.reconcileSessionPolicies, reconcileSessionTitles: scope.reconcileSessionTitles, recordDiaryProvenance: recordDiaryProvenance, recordFileSentV2: scope.recordFileSentV2, recordRequest: recordRequest, recordSentMessagesV2: scope.recordSentMessagesV2,
        recordServeSuccessFor: scope.recordServeSuccessFor, redactKnownTokensOnly: scope.redactKnownTokensOnly, refineExperiences: refineExperiences, refreshAllDefaultWakeConfigsV2: scope.refreshAllDefaultWakeConfigsV2, refreshGroupMuteV2: scope.refreshGroupMuteV2, reinforceMemory: reinforceMemory,
        rejectDiaryAttr: rejectDiaryAttr, releaseLock: scope.releaseLock, reloadConfigIntoMemory: scope.reloadConfigIntoMemory, removeEpisode: removeEpisode, removeExperience: removeExperience, removeLearning: removeLearning, removeSelf: removeSelf, renderPresetPromptYaml: renderPresetPromptYaml,
        reopenOwnerTodo: reopenOwnerTodo, replyTimingV2: scope.replyTimingV2, requestedReadThroughSeqV2: requestedReadThroughSeqV2, residentBudgetV2: scope.residentBudgetV2, resolveAffinityConfig: resolveAffinityConfig, resolveAtTargetV2: scope.resolveAtTargetV2,
        resolveAudioProcessing: resolveAudioProcessing, resolveConstitutionConfig: resolveConstitutionConfig, resolveEmotionConfig: resolveEmotionConfig, resolveExperienceConfig: resolveExperienceConfig, resolveFilePathForOperator: scope.resolveFilePathForOperator,
        resolveFilePathForV2: scope.resolveFilePathForV2, resolveForgetConfig: resolveForgetConfig, resolveGroupMemberName: scope.resolveGroupMemberName, resolveIntimacyEmotionConfig: resolveIntimacyEmotionConfig, resolveLearningConfig: resolveLearningConfig, resolveLifeConfig: resolveLifeConfig,
        resolveModelChain: scope.resolveModelChain, resolvePeerStateConfig: resolvePeerStateConfig, resolveReadDelayV2: resolveReadDelayV2, resolveRefImageFromMessage: scope.resolveRefImageFromMessage, resolveReplyInfo: scope.resolveReplyInfo, resolveReplyTargetV2: scope.resolveReplyTargetV2,
        resolveSemanticConfig: resolveSemanticConfig, resolveSpeakEmotion: scope.resolveSpeakEmotion, resolveViewConfig: resolveViewConfig, resolveVoicePathForOperator: scope.resolveVoicePathForOperator, resolveVoicePathForV2: scope.resolveVoicePathForV2, retireSession: scope.retireSession, reverse: scope.reverse,
        roleCharStats: roleCharStats, roleFilePath: scope.roleFilePath, get roleInjectMaxChars() { return scope.roleInjectMaxChars; }, set roleInjectMaxChars(v) { scope.roleInjectMaxChars = v; },
        roleSectionReport: roleSectionReport, roleSummaries: scope.roleSummaries, roleWarnings: scope.roleWarnings, rollbackRefine: rollbackRefine, runLayeredRegression: runLayeredRegression, runMemeJobV2: scope.runMemeJobV2, runSlangExtraction: scope.runSlangExtraction, runSlangResearch: scope.runSlangResearch,
        safeFetchBuffer: safeFetchBuffer, sanitizeOutgoingBubbles: sanitizeOutgoingBubbles, sanitizeRoleName: sanitizeRoleName, sanitizeSendFileName: sanitizeSendFileName, saveMemeJobs: scope.saveMemeJobs, saveMemeV2: scope.saveMemeV2, saveModelChainState: scope.saveModelChainState,
        saveSlangStore: scope.saveSlangStore, saveSocialV2State: scope.saveSocialV2State, saveState: scope.saveState, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, searchFaces: searchFaces, searchMemes: scope.searchMemes, searchSceneDiary: searchSceneDiary,
        searchSlangSeed: searchSlangSeed, seenForwardIds: seenForwardIds, get selfDisplayName() { return scope.selfDisplayName; }, set selfDisplayName(v) { scope.selfDisplayName = v; },
        selfIdentityTextV2: scope.selfIdentityTextV2, get selfUserId() { return scope.selfUserId; }, set selfUserId(v) { scope.selfUserId = v; }, sendBurstToQQ: scope.sendBurstToQQ, sendFileV2: scope.sendFileV2, sendMemeV2: scope.sendMemeV2,
        sendMessagesV2: scope.sendMessagesV2, sendPhotoFileV2: scope.sendPhotoFileV2, sendStickerV2: scope.sendStickerV2, sendToolSucceededSessions: scope.sendToolSucceededSessions, sendVoiceForV2: scope.sendVoiceForV2, sendVoiceV2: scope.sendVoiceV2, sendWakePromptV2: scope.sendWakePromptV2,
        get sessionEpoch() { return scope.sessionEpoch; }, set sessionEpoch(v) { scope.sessionEpoch = v; }, sessionModels: scope.sessionModels, sessionPromises: scope.sessionPromises, setAnchor: setAnchor,
        setCapacity: setCapacity, setInitialPrompt: scope.setInitialPrompt, setStickerRemarkV2: scope.setStickerRemarkV2, setupSleepTimerV2: scope.setupSleepTimerV2, shouldBlockSilentReply: scope.shouldBlockSilentReply,
        get slangEntries() { return scope.slangEntries; }, set slangEntries(v) { scope.slangEntries = v; }, slangExtractionCooldowns: scope.slangExtractionCooldowns, slangResearchingIds: scope.slangResearchingIds,
        slangSeedStats: slangSeedStats, get slangStoreWritable() { return scope.slangStoreWritable; }, set slangStoreWritable(v) { scope.slangStoreWritable = v; },
        slangSubmitTimes: scope.slangSubmitTimes, slangWindows: scope.slangWindows, sleep: scope.sleep, snapshotOf: snapshotOf, snowlumaHealthSnapshot: scope.snowlumaHealthSnapshot, social: scope.social, socialV2: scope.socialV2, spawn: spawn, speakGateBlockV2: scope.speakGateBlockV2, splitTraitText: splitTraitText,
        get state() { return scope.state; }, set state(v) { scope.state = v; },
        get stateDirHardened() { return scope.stateDirHardened; }, set stateDirHardened(v) { scope.stateDirHardened = v; }, steerStats: scope.steerStats, stickerEnabled: scope.stickerEnabled,
        get stickerEntries() { return scope.stickerEntries; }, set stickerEntries(v) { scope.stickerEntries = v; },
        get stickerStoreWritable() { return scope.stickerStoreWritable; }, set stickerStoreWritable(v) { scope.stickerStoreWritable = v; },
        get stickerSyncedAt() { return scope.stickerSyncedAt; }, set stickerSyncedAt(v) { scope.stickerSyncedAt = v; }, stopRetiredSessionWork: scope.stopRetiredSessionWork, suggestQuietMsV2: scope.suggestQuietMsV2,
        summarizeAndPurgeSlangSessions: scope.summarizeAndPurgeSlangSessions, sweepOrphanMachineSessions: scope.sweepOrphanMachineSessions, sweepOwnerTodo: sweepOwnerTodo, sweepSupersededBridgeSessions: scope.sweepSupersededBridgeSessions, syncStickerLibrary: scope.syncStickerLibrary, synthesize: synthesize,
        tasteCfg: scope.tasteCfg, tasteEnabled: scope.tasteEnabled, tasteSnapshotForPrompt: scope.tasteSnapshotForPrompt, tasteStore: scope.tasteStore, tierQuotaStrikes: tierQuotaStrikes, tierStore: scope.tierStore, tierVerifier: scope.tierVerifier, tiersOfProvider: scope.tiersOfProvider, toModelMedia: scope.toModelMedia,
        tokenCanReadSession, tokenCanSendTo, identityTokenOk, identityQuotaStatus, describeIdentityQuota: describeQuota, groupImageGate: (key, token) => groupImageGate(key, token), selfSpeechElsewhere: (key) => speechElsewhere(selfSpeechFile, key), noteSelfSpeech: (key) => noteSpeech(selfSpeechFile, key), describeSpeechElsewhere: describeSpeechElsewhere, noteSelfPresence: (key) => claim(selfPresenceFile, key), whoIsThere: () => whoIsThere(selfPresenceFile), describePresence: describePresence, tokenLedger: scope.tokenLedger, toolCallNames: scope.toolCallNames, touchLife: touchLife, truncateText: truncateText, ttsConfig: ttsConfig, turnDeliveredSeqs: scope.turnDeliveredSeqs, turnLeaseNoted: scope.turnLeaseNoted,
        turnWaitCounts: scope.turnWaitCounts, unquoteJsonString: unquoteJsonString, unreadNewerThanReplyV2: unreadNewerThanReplyV2, unwrap: unwrap, v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, v2TurnStartAt: scope.v2TurnStartAt, validateRoleContent: scope.validateRoleContent,
        validateRoleName: scope.validateRoleName, verifyFileUploadedV2: scope.verifyFileUploadedV2, verifyVoiceMessageSent: scope.verifyVoiceMessageSent, videoJobView: videoJobView, videoJobs: scope.videoJobs, videoMediaToImageParts: videoMediaToImageParts, voiceBudgetCheck: scope.voiceBudgetCheck,
        voiceBudgetCommit: scope.voiceBudgetCommit, voiceCfg: scope.voiceCfg, voiceLibrary: scope.voiceLibrary, wakeConfigMissCount: scope.wakeConfigMissCount, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, withFaceImages: scope.withFaceImages, withTimeout: scope.withTimeout, worldDir: worldDir,
        writeLingxiAuto: scope.writeLingxiAuto, writeRoleContent: scope.writeRoleContent, writeRoleState: scope.writeRoleState, yaml: scope.yaml,
        };
      }
      return consoleScopeView;
    }
    const server = scope.http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`); }
      catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'Connection': 'close' });
        res.end(JSON.stringify({ ok: false, error: '无效的请求地址' }));
        return;
      }
      const SECURITY_HEADERS = {
        'X-Frame-Options': 'DENY',
        // 2026-12-07：时间线「查看原文」用 data: URL 显示截图；不加 img-src 时被 default-src 拦成破图。
        // 2026-12-08：游戏模式按钮 fetch 到本机 3210 服务，default-src 'self' 会拦掉跨端口请求，
        // 表现为「服务未启动 / 调用失败：3210 服务没有响应」。精确放行 127.0.0.1:3210，不放宽其他。
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:3210",
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      };
      // 最近一次读到的请求体，只给下面那句「key 填错了」的翻译用（见 sendJson）。
      let lastJsonBody = null;
      const sendJson = (obj, status = 200) => {
        /**
         * 单点翻译「agent token 无效」：这 403 有 ~60 个出口，逐处改既容易漏也没法保证口径一致，
         * 所以在唯一的出口上统一处理。
         *
         * 2026-11-12：弱档模型把工具 schema 里的格式样例 `group:群号` 当成本会话 key，
         * 每次调用都拿到这句「agent token 无效」，于是它判断令牌过期，连开 6 步去换令牌、
         * 换工具，最后放弃发言 —— 令牌一步都没错。这层把「key 错」单独翻译成能照着改的话，
         * 模型下一句就能填对（判定逻辑在 key-hint.js，单测 test-key-hint.mjs）。
         */
        if (status === 403 && obj && obj.error === 'agent token 无效') {
          const bodyKey = lastJsonBody?.key ?? lastJsonBody?.groupId ?? url.searchParams.get('key');
          const bodyToken = req.headers['x-agent-token'] ?? lastJsonBody?.token ?? url.searchParams.get('token');
          const hint = keyHintFor(bodyKey, bodyToken, findKeyByAgentToken);
          if (hint) {
            obj = { ok: false, error: hint, keyHint: true };
          } else {
            // 令牌失效自恢复（2026-12-06）：key 没错、令牌却是刚被 retireSession 换下来的旧令牌时，
            // 回带当前新令牌让 agent 自己重试（社区成熟做法「失效强制刷一次」）。
            // 只在命中宽限表 + key 匹配 + 目标会话有新令牌时回带；其余情况保持原报错。
            const renew = renewTokenHintFor(bodyToken, bodyKey, {
              graceLookup: (token) => scope.retiredAgentTokens.get(token) ?? null,
              liveTokenFor: (key) => scope.socialV2.conversations.get(scope.canonicalV2Key(key) ?? key)?.agentToken ?? null,
            });
            if (renew) obj = { ok: false, error: renew.error, tokenRenew: true, key: renew.key, newToken: renew.newToken };
          }
        }
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
        res.end(JSON.stringify(obj, null, 2));
      };
      // maxBytes 可放大：杂活链网关要转发整段对话做摘要，1MB 根本装不下（2026-11-11）。
      // 默认值不变，其余路由的行为一模一样。
      const readBody = (maxBytes = 1_000_000) => new Promise((resolve, reject) => {
        const MAX_BODY_BYTES = maxBytes;
        const chunks = [];
        let total = 0;
        let settled = false;
        let bodyTimer = null;
        const fail = (status, message) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          const err = new Error(message);
          err.statusCode = status;
          reject(err);
        };
        const done = (val) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          lastJsonBody = val;
          resolve(val);
        };
        // 提前按 Content-Length 拒绝超限请求体
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
          fail(413, '请求体过大（超过 1MB）');
          return;
        }
        bodyTimer = setTimeout(() => fail(400, '请求体读取超时'), 30000);
        req.on('data', (c) => {
          if (settled) return;
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
          total += buf.length;
          if (total > MAX_BODY_BYTES) {
            req.pause();
            fail(413, '请求体过大（超过 1MB）');
            return;
          }
          chunks.push(buf);
        });
        req.on('end', () => {
          if (settled) return;
          const data = Buffer.concat(chunks).toString('utf8');
          if (!data.trim()) { done({}); return; }
          let parsed;
          try { parsed = JSON.parse(data); } catch { fail(400, '请求体必须是合法 JSON'); return; }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            fail(400, '请求体必须是 JSON 对象');
            return;
          }
          done(parsed);
        });
        // 请求体超限/连接异常时也要结束等待，避免 handler 悬挂
        req.on('error', () => fail(400, '请求体读取失败'));
        req.on('aborted', () => fail(400, '请求体读取中断'));
      });
      // 浏览器会自动请求 /favicon.ico，且**不带控制台令牌**。若让它落到下面的鉴权分支，
      // 每次打开控制台都会在 DevTools 里留一条 401 噪音（离线预览 fixture 早已用 204 处理，
      // 真实服务端此前与自己的 fixture 行为不一致）。这里在任何鉴权之前直接 204 收掉。
      if (req.method === 'GET' && (url.pathname === '/favicon.ico' || url.pathname === '/apple-touch-icon.png')) {
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      // Host 头校验（DNS rebinding 硬化）：控制台只监听 127.0.0.1，因此合法请求的 Host
      // 只可能是 127.0.0.1 / localhost / [::1] 加本端口。攻击者用一个 TTL=0 的域名解析到
      // 127.0.0.1 时，浏览器会把 evil.com:3100 当作同源，Origin 校验随之失效；卡住 Host
      // 这一层后，这类请求在进入任何业务分支之前就被拒掉。
      // 反代/端口转发场景会被一并拒绝——这是有意的（要远程访问请用 SSH 隧道并自行承担）。
      const hostHeader = String(req.headers.host ?? '');
      // 用**实际绑定端口**而不是配置值：测试夹具用 consolePort: 0 让系统分配端口，
      // 配置里那个 0 不是请求里的 Host 端口。请求必然发生在 listen 之后，所以这里拿得到。
      const boundPort = server.address()?.port ?? port;
      const allowedHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
      if (!allowedHosts.includes(hostHeader.toLowerCase())) {
        sendJson({ ok: false, error: `Host 头不被允许（${hostHeader || '缺失'}）：控制台只接受本机回环访问` }, 403);
        return;
      }
      // ══ 杂活链网关（2026-11-11 20:20，老大定案）════════════════════════════════
      // 诉求原文：「杂活必须先是魔塔，魔塔不够了自动切换 hf，和我们的链结构一样，可以升级降级」。
      //
      // 为什么放在桥接而不是 DSH：`dsh-compaction-basic` 的配置项是严格白名单，摘要只有
      // `summarizationProvider` / `summarizationModel` 两个**单值**字段，没有任何 fallback /
      // chain 形式（加字段会直接校验失败）。所以把「链」放在桥接这一层：
      //   DSH 侧只认一个 provider（housekeeping）+ 一个模型名（auto），
      //   真正的档序由 `dsh.housekeepingChain` 决定。
      //
      // 降级：某档返回额度/限流/硬故障 → 记罚（quarantineTier / coolDownTier）→ 立刻试下一档。
      // 升级：探针本就把 housekeepingChain 纳入目标（见 quotaProbeTargets），恢复后
      //       isTierBlocked 放开，下一次请求自动回到链头 —— 与群聊/私聊的升降级同一套机制。
      //
      // 鉴权独立于控制台令牌：DSH 的 provider 配置里只有 apiKey 一个位置可放凭据，
      // 不该把控制台令牌写进去（它能改模式、发消息）。
      // ══ 通用网关别名（2026-11-29）════════════════════════════════════════════
      // 抄 LiteLLM 的三作用域：retry=同档重试、fallback=换档、cooldown=全局摘档。
      // 不另造调度器——档位健康/隔离/冷却/号池全部复用既有实现，这里只补四件事：
      //   ① 按用途别名选链（auto / group / private / scripts）
      //   ② 按 key 限用途 + 可选日请求数预算
      //   ③ 能力前置过滤（图片只给实测白名单档；窗口装不下的档不试）
      //   ④ 每次决策落 JSONL，可回放「为什么选它 / 为什么跳过」
      const GATEWAY_ALIASES = ['auto', 'housekeeping', 'group', 'private', 'scripts', 'vision'];
      const GATEWAY_KEYS_FILE = scope.path.join(scope.STATE_DIR, 'gateway-keys.json');
      const GATEWAY_DECISIONS_FILE = scope.path.join(scope.STATE_DIR, 'gateway-decisions.jsonl');
      const GATEWAY_USAGE_FILE = scope.path.join(scope.STATE_DIR, 'gateway-usage.json');

      function gatewayKeysDoc() {
        // 2026-12-12：读/首次生成这段搬到 src/gateway/gateway-keys.js（33 行 → 5 行）。
        // 搬它的理由不是为了行数：那段逻辑守的是"文件坏掉也绝不自动重建"这条不可逆规则
        // （重建=轮换全部 key=所有调用方瞬间 401），埋在这 1 万行里没人测得到。
        // 现在 test-gateway-keys.mjs 拿临时目录把它钉住了。
        return ensureGatewayKeys({
          keysFile: GATEWAY_KEYS_FILE,
          stateDir: scope.STATE_DIR,
          fs: scope.fs,
          crypto: scope.crypto,
          log: log,
        });
      }

      function gatewayAuth(req) {
        // 2026-12-12：规则本体搬到 src/gateway/gateway-routing.js（26 行 → 3 行）。
        // 守的是「housekeeping key 与用途 key 的权限边界」，这种线不该埋在 1 万行处理器里。
        return gatewayAuthOf(req, { credential: readCredential, keysDoc: gatewayKeysDoc });
      }

      // 2026-12-12：计量/预算/留痕四段搬到 src/gateway/gateway-usage.js（43 行 → 12 行）。
      // 搬的理由：这段每次请求都过，错的方式都是「数字慢慢不对」而不是抛错，埋在这里测不到。
      const gatewayUsage = createGatewayUsage({
        usageFile: GATEWAY_USAGE_FILE,
        decisionsFile: GATEWAY_DECISIONS_FILE,
        stateDir: scope.STATE_DIR,
        fs: scope.fs,
      });
      function gatewayBudgetAllows(auth) { return gatewayUsage.budgetAllows(auth); }
      function gatewayUsageBump(auth, tokens) { gatewayUsage.bump(auth, tokens); }
      function gatewayDecisions(rec) { gatewayUsage.decisions(rec); }
      // 2026-12-11 复读的「成熟杠杆」：采样惩罚。
      // OpenAI 官方口径：frequency_penalty 按「token 在已生成文本里出现的次数」惩罚，直接降低
      // 逐字复述的概率；presence_penalty 惩罚「已出现过」的 token，推动换话题；合理区间 0.1~1，
      // 超过 2 会明显掉质量。这比事后拦句子更靠前——不阻止她开口，只让她别用同一套词。
      // 只在聊天别名上生效（private/group/scripts），杂活/摘要不加（要的是稳定复现，不是多样性）。
      function withRepetitionPenalty(payload, alias) {
        // 2026-12-12：惩罚器本体搬到 src/gateway/gateway-usage.js（14 行 → 2 行）。
        return applyRepetitionPenalty(payload, alias, scope.cfg);
      }
      function gatewayChainOf(alias) {
        // 2026-12-12：规则本体搬到 src/gateway/gateway-routing.js（27 行 → 3 行）。
        // 视觉档为什么只放两家、auto 为什么走 housekeepingChain，这些取舍现在能在测试里钉住。
        return gatewayChainOfAlias(alias, { cfg: scope.cfg, resolveModelChain: scope.resolveModelChain });
      }
      // 2026-12-08（A-P1）：会话键。网关要保留「智能调档」，必须先能认出「这是哪个会话」。
      // 优先级：显式头 > OpenAI 的 user 字段 > 内容指纹。
      // 指纹取「model + 首条 system + 首条 user 前 200 字」：同一会话稳定；
      // 压缩后前缀变化会得到新键（可接受：新键从链头重新评估，不继承旧失败）。
      function gatewaySessionKeyOf(payload, req) {
        // 2026-12-12：规则本体搬到 src/gateway/gateway-routing.js（27 行 → 3 行）。
        // 搬的理由：这条键决定「粘性钉档命中不命中」，而它原来只能在起整个 bridge 之后才碰得到。
        return gatewaySessionKeyOfRaw(payload, req, { crypto: scope.crypto });
      }
      // ── 会话粘性 / 钉档（2026-12-10 A-3）──────────────────────────────────
      // 社区口径同 OpenRouter 的 sticky routing：把「一轮对话」钉在同一条上游档上。
      // 好处 ①：上游 prompt cache 不会因为换档而整段作废（长会话一次重算十几万 token）；
      // 好处 ②：同一个人的多轮聊天语气不漂。代价：钉住的档变慢时，只能等它自己失败
      // 或本轮切走后由健康排序换掉（所以有 TTL + 失败即解钉，不做永久绑定）。
      // 与「智能调档」不冲突：智能调档管本轮选谁，粘性只把**上一轮赢的档**提回队首。
      const GATEWAY_PINS_FILE = scope.path.join(scope.STATE_DIR, 'gateway-pins.json');
      let gatewayPinsCache = null;
      function gatewayStickyCfg() {
        const g = (scope.cfg.dsh && scope.cfg.dsh.gateway && typeof scope.cfg.dsh.gateway === 'object') ? scope.cfg.dsh.gateway : {};
        return {
          on: g.sticky !== false,
          ttlMs: Number(g.stickyTtlMs) > 0 ? Number(g.stickyTtlMs) : 30 * 60_000,
        };
      }
      function gatewayPinsLoad() {
        if (gatewayPinsCache) return gatewayPinsCache;
        try {
          const doc = JSON.parse(scope.fs.readFileSync(GATEWAY_PINS_FILE, 'utf8'));
          gatewayPinsCache = (doc && doc.pins && typeof doc.pins === 'object') ? doc.pins : {};
        } catch { gatewayPinsCache = {}; }
        return gatewayPinsCache;
      }
      function gatewayPinsSave() {
        try {
          scope.fs.mkdirSync(scope.STATE_DIR, { recursive: true });
          const tmp = `${GATEWAY_PINS_FILE}.${process.pid}.tmp`;
          scope.fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), pins: gatewayPinsLoad() }), 'utf8');
          scope.fs.renameSync(tmp, GATEWAY_PINS_FILE);
        } catch { /* 钉子落盘失败不影响转发 */ }
      }
      function gatewayPinGet(sessionKey, alias) {
        const s = gatewayStickyCfg();
        if (!s.on || !sessionKey) return null;
        const rec = gatewayPinsLoad()[`${alias}|${sessionKey}`];
        if (!rec || !rec.tier) return null;
        if (Date.now() - Number(rec.at || 0) > s.ttlMs) return null;
        return rec;
      }
      function gatewayPinSet(sessionKey, alias, tier) {
        const s = gatewayStickyCfg();
        if (!s.on || !sessionKey || !tier) return;
        const pins = gatewayPinsLoad();
        const id = `${alias}|${sessionKey}`;
        const cur = pins[id];
        if (cur && cur.tier === tier) { cur.at = Date.now(); gatewayPinsSave(); return; }
        pins[id] = { tier, at: Date.now() };
        const now = Date.now();
        for (const [k, v] of Object.entries(pins)) {
          if (now - Number(v?.at || 0) > s.ttlMs) delete pins[k];
        }
        gatewayPinsSave();
      }
      function gatewayPinDrop(sessionKey, alias, tier) {
        const pins = gatewayPinsLoad();
        const id = `${alias}|${sessionKey}`;
        if (!pins[id]) return;
        if (tier && pins[id].tier !== tier) return;
        delete pins[id];
        gatewayPinsSave();
      }
      function gatewayHasImage(payload) {
        const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
        return msgs.some((m) => Array.isArray(m?.content)
          && m.content.some((p) => p && (p.type === 'image_url' || p.type === 'image')));
      }
      // 网关是直连上游，不经过 DSH 的 `<provider>-vision` 孪生路由；
      // 所以只认「直连实测能读图」的档，孪生名一律不算——否则图片会被静默丢掉
      // （2026-11-29 实测：qoder 只有孪生能看图，走会话代理会把 image part 压成文本）。
      // 目录声明也不可信（11-05 教训：声明 image 的档实际看不见）。
      // 需要扩充时在 config.socialV2.media.imageDescribe.gatewayVisionCapable 里点名。
      // 2026-12-12：视觉档白名单与窗口估算搬进 src/gateway/gateway-routing.js（34 行 → 6 行）。
      // 估错的后果是「图片档全被窗口过滤 → 413」或「把 base64 当 token → 所有档都装不下」，都不报错。
      function gatewayVisionTiers() { return visionTiersOf(scope.cfg); }
      function gatewayEstimateTokens(payload) { return estimateTokens(payload); }
      // ── 上游「额度耗尽，引导去充值」的专属报文（2026-12-01）────────────────
      // 现场：qoder 22:17 起连续 12 次 AUTH 失败。原文是
      //   401: {"message":"上游信封错误: HTTP 403 {\"code\":\"112\",\"message\":\"{\\\"pricingUrl\\\":\\\"https://qoder.com.cn/pricing?client=qoder\\\"}\"}",
      //          "code":"invalid_api_key","type":"qoder_error"}
      // 真语义是**这个账号没额度了、引导去充值**（HTTP 403 + 内层业务码 112 + pricingUrl），
      // 但外层被插件套成 code:invalid_api_key → 下面的 401/403 兜底判成 'auth' →
      // TIER_HARD_RE 命中「密钥失效」→ quarantineProvider 把整个 provider 封 3 天。
      // 代价：群聊链第 2 档、私聊链第 4 档一起消失（一个号的额度问题连坐全厂）。
      // 判据：**必须同时**看到「引导充值/定价页」与「上游 403」，两者缺一不认 ——
      // 只认 pricingUrl 会误伤真·鉴权失败（凭据失效也可能带链接），只认 403 会把全部 403 吞成额度。
      // 官方码表（docs.qoder.com/zh/cli/sdk/errors）里 105 才是「登录态/Token 过期」，
      // 110/113/115-119/122/114 全是**用量与配额**族；112 带 pricingUrl 属同一族（码表未列）。
      // 上游「额度耗尽，引导去充值」的判据住在 src/quota-scope-policy.js（桥接与审计脚本共用一份），
      // 这里不再另写一份 —— 11-30 的误封有一半就是三处判定漂移出来的。
      // 账号级封禁/风控预警（teleagent 私有码段）与分类顺序住在 src/gateway/fail-classify.js，
      // 这里只接 scope：外壳里的判定测不到真覆盖，搬出去才既被真测又不摊薄分母。
      const gatewayClassifyFailure = createGatewayFailureClassifier({
        isContentRefusal: (s) => scope.isContentRefusal(s),
        isUpstreamBillingWall,
        isTierQuotaExhausted: (s) => scope.isTierQuotaExhausted(s),
        isTierThrottled: (s) => scope.isTierThrottled(s),
      });

      let createConsoleGatewayRouteImpl = null;
      if (url.pathname === '/v1/chat/completions' || url.pathname === '/v1/models') {
        if (!createConsoleGatewayRouteImpl) createConsoleGatewayRouteImpl = createConsoleGatewayRoute({ gatewayClassifyFailure, msClassifyFailure: msClassifyFailure, msReport: msReport, coolDownTier: scope.coolDownTier, hasMessageContent: hasMessageContent, gatewayBodyError: gatewayBodyError, withRepetitionPenalty, routerV1Headers: scope.routerV1Headers, gatewayAcquire: scope.gatewayAcquire, readCredential: readCredential, msPickKeys: msPickKeys, workbuddyPortCursor: scope.workbuddyPortCursor, SECURITY_HEADERS, GATEWAY_ALIASES, PLUGIN_PROXY_PROVIDERS: scope.PLUGIN_PROXY_PROVIDERS, QUOTA_PING_ENDPOINTS: QUOTA_PING_ENDPOINTS, cfg: scope.cfg, chainRate: scope.chainRate, clearThrottleStreak: clearThrottleStreak, deepAiLocalEndpoint: deepAiLocalEndpoint, effectivePromotion: scope.effectivePromotion, gatewayAuth, gatewayBudgetAllows, gatewayChainOf, gatewayDecisions, gatewayEstimateTokens, gatewayHasImage, gatewayLimits: scope.gatewayLimits, gatewayPinDrop, gatewayPinGet, gatewayPinSet, gatewayRetryAllowed: gatewayRetryAllowed, gatewayRetryNote: gatewayRetryNote, gatewaySessionKeyOf, gatewayStickyCfg, gatewayUsageBump, gatewayVisionTiers, isTierBlocked: scope.isTierBlocked, logThrottled: logThrottled, modelWindowOf: scope.modelWindowOf, officeAceEndpoint: officeAceEndpoint, ofmGatewayKey: ofmGatewayKey, ofmGatewayV1Endpoint: ofmGatewayV1Endpoint, pluginSessionChat: scope.pluginSessionChat, quarantineTier: scope.quarantineTier, quarantineTierUntil: scope.quarantineTierUntil, quotaAtLimit: scope.quotaAtLimit, readBody, recentBadCount: scope.recentBadCount, recordTierOutcome: scope.recordTierOutcome, rejectGatewayBodyError: rejectGatewayBodyError, routerV1Endpoint: scope.routerV1Endpoint, tierHealth: tierHealth, workbuddyProxyPorts: scope.workbuddyProxyPorts });
        await createConsoleGatewayRouteImpl({ req, res, url, sendJson });
        return;
      }
      // 控制台鉴权：所有请求需带 x-console-token 或 ?token=
      // 定长比较：`!==` 会在第一个不同的字符处短路，理论上可被本机进程用响应时延逐字节试探。
      // 令牌是 192 bit 随机值且只监听回环，所以这是纵深防御而非在野漏洞。
      const suppliedToken = String(url.searchParams.get('token') ?? req.headers['x-console-token'] ?? '');
      const tokenMatches = (() => {
        if (!consoleToken) return false; // 上面已拒绝空令牌；真出现也只许失败关闭，绝不 return true
        const a = Buffer.from(suppliedToken, 'utf8');
        const b = Buffer.from(consoleToken, 'utf8');
        if (a.length !== b.length) return false;
        return scope.crypto.timingSafeEqual(a, b);
      })();
      if (consoleToken && !tokenMatches) {
        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
          // 这里原来只有一行 `prompt('请输入控制台访问令牌')`。11-24 实测它会把用户锁死：
          // ① console.html 存完 localStorage 就用 replaceState 把 ?token= 从地址栏抹掉，
          //    所以 F5 刷出来的永远是光秃秃的 `/`；② 浏览器（Edge/Chrome）对同一页面连续
          //    弹过几次 prompt 后会「阻止此页面创建更多对话框」，此后 prompt 静默返回 null，
          //    既没输入框也不报错 —— 页面停在一张白纸上，人连贴令牌的机会都没有。
          // 现在改成两步自愈：先信浏览器已存的那份（同源可读 localStorage），无声重放一次；
          // 重放也没过（令牌被轮换/存的是旧的）就清掉旧值、摆出真表单让人贴。不依赖任何弹窗。
          res.end(TOKEN_FORM_HTML);
        } else {
          sendJson({ ok: false, error: '未授权：请提供控制台访问令牌' }, 401);
        }
        return;
      }
      // 智能体调用隔离（集中关卡）。
      //
      // 背景：控制台令牌是「管理端全权」，会话令牌是「只能动自己这个会话」。MCP 工具进程
      // 两者都持有，所以「这次请求到底是智能体发的还是管理端发的」必须由请求自己声明。
      // 各端点用 `if (x-agent-token && !agentTokenOk(...))` 做会话绑定校验，但那个写法在
      // **头缺失时整条跳过** —— 而头缺失恰恰是模型没传 token 时的自然结果
      // （旧版 mcp-snowluma-safe.js 用 `...(token ? {...} : {})` 直接省略了这个头）。
      // 于是「漏传令牌」不是被拒绝，而是**升级成控制台全权**：典型的 confused deputy。
      //
      // 现在 MCP 端一律带上 x-agent-call: 1；带了令牌就必须命中某个活跃会话，
      // 端点自己漏写校验也不会退回管理端。
      //
      // 但「没带令牌」的智能体调用不能一律拒绝：closed-agent（管理员私聊）模式下模型
      // 本来就**没有**会话令牌（令牌只在 reserved2 的唤醒提示里下发），而 qq_send_group_message
      // / qq_list_groups 等工具必须在这个模式里可用（工具描述写的也是"closed-agent 模式不需要"）。
      // 这些端点各自按模式判定（/api/send/* 只在 closed-agent 放行；/api/images/* 在 reserved2
      // 强制要令牌；/api/status 对智能体调用只回最小对象），所以这里把「无令牌智能体调用」
      // 限制到这条非 v2 会话面；整个 /api/socialV2/ 前缀一概不放——那里的 token 校验全是
      // `if (x-agent-token && …)`，放进来就等于退化成管理端全权（confused deputy）。
      if (req.headers['x-agent-call'] !== undefined) {
        const agentToken = req.headers['x-agent-token'];
        const hasToken = typeof agentToken === 'string' && agentToken !== '';
        // 这里**唯一**保留退役令牌宽限期：换本子那一刻正在跑的回合手里还是旧令牌，
        // 让它把这一轮工具调用（发送/取图/状态这类不绑定具体会话的端点）走完，
        // 不要 403 空转一轮。逐端点的会话绑定（agentTokenOk）不再接受旧令牌。
        // 身份票也要过这道门（2026-12-19）：它不是会话令牌，但确实是「智能体调用」，
        // 不能因此被判成管理端全权，更不能被一律 403 —— 端点那边仍按白名单+配额逐条判。
        if (hasToken && !isLiveAgentToken(agentToken) && !identityTokenOk(agentToken) && !scope.agentTokenInGrace(agentToken, null)) {
          sendJson({ ok: false, error: '未授权：智能体调用携带的会话令牌无效' }, 403);
          return;
        }
        if (!hasToken) {
          const tokenlessAgentAllowed = url.pathname === '/api/status'
            || url.pathname.startsWith('/api/send/')
            || url.pathname.startsWith('/api/images/');
          if (!tokenlessAgentAllowed) {
            sendJson({ ok: false, error: '未授权：该接口的智能体调用必须携带有效的会话令牌' }, 403);
            return;
          }
        }
      }
      // CSRF 防护：所有写操作必须是 application/json，且（若带 Origin）必须来自本机页面。
      // 默认未配 consoleToken 时，这可阻止任意网页用表单/跨站请求触发
      // /api/restart、/api/workspace/reset、/api/role 等破坏性接口。
      if (req.method !== 'GET') {
        const ctype = String(req.headers['content-type'] ?? '');
        if (!ctype.toLowerCase().includes('application/json')) {
          sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
          return;
        }
        const origin = req.headers['origin'];
        if (origin) {
          let originHost = '';
          try { originHost = new URL(String(origin)).host; } catch {}
          if (![`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`].includes(originHost)) {
            sendJson({ ok: false, error: '跨站请求被拒绝' }, 403);
            return;
          }
        }
      }
      try {
        if (await handleConsoleRouteChain(getConsoleScopeView(), { readBody, req, res, SECURITY_HEADERS, sendJson, url })) return;
        sendJson({ ok: false, error: 'not found' }, 404);
      } catch (error) {
        const status = Number(error?.statusCode) || 500;
        sendJson({ ok: false, error: error?.message ?? String(error) }, status);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      log(`本地控制台已启动：http://127.0.0.1:${port}`);
      // 管家 P0 兜底：桥完全在线后补发一次待发标记（butler 启动子进程也会调，这里是双保险）。
      setTimeout(() => { void scope.flushButlerNotification(); }, 8000);
      // 权限申请提醒：调度器写待发文件，这里每分钟补发一次（发送失败保留，下次再来）。
      setTimeout(() => { void scope.flushPermissionNotifications(); }, 12000);
      setInterval(() => { void scope.flushPermissionNotifications(); }, 60000).unref?.();
    });
    // 端口被占用有两种情况，必须分开处理（2026-11-15 查静默退出时发现）：
    //   a) 已有健康实例在跑（多起了一个）→ 安静退出 0，别在 exit-trace 里留「崩溃」；
    //   b) 旧实例刚被杀、端口还没释放（重启瞬间）→ 等 3 秒重试监听，最多 5 次，
    //      以前这里直接 exit 2，结果「杀旧 + 起新」撞上释放延迟就变成桥接彻底没了。
    let listenAttempts = 0;
    const retryListen = () => {
      if (listenAttempts >= 5) {
        console.error(`[bridge] 控制台端口 ${port} 被占用且占用者不健康，重试 5 次仍失败，退出。`);
        process.exit(2);
      }
      setTimeout(() => {
        listenAttempts += 1;
        log(`控制台端口 ${port} 仍被占用，第 ${listenAttempts} 次重试监听…`);
        try { server.listen(port, '127.0.0.1'); } catch (e) { log('重试监听失败:', e?.message ?? e); retryListen(); }
      }, 3000);
    };
    server.on('error', (error) => {
      log(`控制台服务错误: ${error?.message ?? error}`);
      if (error?.code !== 'EADDRINUSE') { process.exit(1); return; }
      void (async () => {
        const token = consoleToken;
        try {
          const probe = await fetch(`http://127.0.0.1:${port}/api/status`, {
            headers: token ? { 'x-console-token': token } : {},
            signal: AbortSignal.timeout(3000),
          });
          if (probe.ok) {
            log('[bridge] 端口已被一个健康实例占用 → 本次启动自动退出（说明已有桥接在跑，不是故障）');
            process.exit(0);
            return;
          }
        } catch { /* 占用者没响应，按端口未释放处理 */ }
        retryListen();
      })();
    });
    return server;
  }
scope.startConsoleServer = startConsoleServer;

  return false;
}
