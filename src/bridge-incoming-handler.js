// 整函数搬出：handleIncoming（343 行，原 src/bridge.js L20657~L20999）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHandleIncoming(deps) {
  const log = deps.log;
  const modeAllowed = deps.modeAllowed;
  const noteRuntimeVenue = deps.noteRuntimeVenue;
  const segmentsToText = deps.segmentsToText;
  const appendEpisodeRow = deps.appendEpisodeRow;
  const extractMediaFromSegments = deps.extractMediaFromSegments;
  const messageMediaStore = deps.messageMediaStore;
  const latestRecallable = deps.latestRecallable;
  const takeBack = deps.takeBack;
  const createOwnerCommands = deps.createOwnerCommands;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const collectors = deps.collectors;
  const queued = deps.queued;
  const seenForwardIds = deps.seenForwardIds;
  const canArchiveSession = deps.canArchiveSession;
  const sanitizeRoleName = deps.sanitizeRoleName;
  const countBegsToday = deps.countBegsToday;
  const describeCooldown = deps.describeCooldown;
  const parseFeedCommand = deps.parseFeedCommand;
  const ownerTodoView = deps.ownerTodoView;
  const markOwnerTodoDone = deps.markOwnerTodoDone;
  const createReserved2Inbound = deps.createReserved2Inbound;
  const extractForwardIds = deps.extractForwardIds;
  const lastSpeakerQq = deps.lastSpeakerQq;
  const detectRedPacket = deps.detectRedPacket;
  const createSocialLegacyInbound = deps.createSocialLegacyInbound;
  const isImageMedia = deps.isImageMedia;
  const decideWake = deps.decideWake;
  const WAKE_SCENES = deps.WAKE_SCENES;
  const createTurnGate = deps.createTurnGate;
  const turnGates = deps.turnGates;
  const formatScoreLine = deps.formatScoreLine;
  const speakerLabelOf = deps.speakerLabelOf;
  const pronounHintFor = deps.pronounHintFor;
  const SENSITIVE_RE = deps.SENSITIVE_RE;
  const logThrottled = deps.logThrottled;
  const mdToPlain = deps.mdToPlain;
  const updateAffinityForMessage = deps.updateAffinityForMessage;
  const resolveGroupMemberName = deps.resolveGroupMemberName;
  const resolveReplyInfo = deps.resolveReplyInfo;
  const onebotHttpAction = deps.onebotHttpAction;
  const maybeGrantDesktopLease = deps.maybeGrantDesktopLease;
  const isQuoteTargetSelf = deps.isQuoteTargetSelf;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const handleProcessVerdict = deps.handleProcessVerdict;
  const sendToQQ = deps.sendToQQ;
  const onebotDeleteMessage = deps.onebotDeleteMessage;
  const handlePendingAnswer = deps.handlePendingAnswer;
  const handleToolAuthCommand = deps.handleToolAuthCommand;
  const handleToolAuthVerdict = deps.handleToolAuthVerdict;
  const handleDesireVerdict = deps.handleDesireVerdict;
  const cancelPendingEntry = deps.cancelPendingEntry;
  const drainPromptQueue = deps.drainPromptQueue;
  const cancelSocialTimers = deps.cancelSocialTimers;
  const clearSocialV2Timers = deps.clearSocialV2Timers;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const saveSocialV2State = deps.saveSocialV2State;
  const groupBudgetOf = deps.groupBudgetOf;
  const todayFeed = deps.todayFeed;
  const getSocialV2State = deps.getSocialV2State;
  const begCooldownRemainOf = deps.begCooldownRemainOf;
  const recordFeed = deps.recordFeed;
  const isDuplicateInbound = deps.isDuplicateInbound;
  const appendSocialV2Message = deps.appendSocialV2Message;
  const feedSlangWindow = deps.feedSlangWindow;
  const updateEmotionForMessage = deps.updateEmotionForMessage;
  const recordRelationshipSignals = deps.recordRelationshipSignals;
  const absorbPendingTopic = deps.absorbPendingTopic;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const roleHintForTurn = deps.roleHintForTurn;
  const mediaHintFor = deps.mediaHintFor;
  const isSocialEnabled = deps.isSocialEnabled;
  const appendRecentMessage = deps.appendRecentMessage;
  const fetchMediaData = deps.fetchMediaData;
  const autoRememberViewed = deps.autoRememberViewed;
  const socialState = deps.socialState;
  const appendSummary = deps.appendSummary;
  const triggerActiveDurationExit = deps.triggerActiveDurationExit;
  const scheduleSocialReply = deps.scheduleSocialReply;
  const isDirectAddress = deps.isDirectAddress;
  const wakeScoreConfig = deps.wakeScoreConfig;
  const pendingTopicsFor = deps.pendingTopicsFor;
  const enterActive = deps.enterActive;
  const buildContextBlock = deps.buildContextBlock;
  const deliverPrompt = deps.deliverPrompt;
  const withSlangContext = deps.withSlangContext;
  const resolveMediaList = deps.resolveMediaList;
  const ensureTurnModel = deps.ensureTurnModel;
  const isCurrentSession = deps.isCurrentSession;
  const shouldAuditKey = deps.shouldAuditKey;
  const isModelSideReject = deps.isModelSideReject;
  const recordDeliveryFailure = deps.recordDeliveryFailure;
  const isOwnPrivateKey = deps.isOwnPrivateKey;
  const shouldNoticeDelivery = deps.shouldNoticeDelivery;
  const auditAndSend = deps.auditAndSend;
  const MAX_MEDIA_STORE_PER_KEY = deps.MAX_MEDIA_STORE_PER_KEY;
  const reverse = deps.reverse;
  const sendToolSucceededSessions = deps.sendToolSucceededSessions;
  const pendingSendToolCalls = deps.pendingSendToolCalls;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const toolCallNames = deps.toolCallNames;
  const social = deps.social;
  const queuedHintAt = deps.queuedHintAt;
  const sessionPromises = deps.sessionPromises;
  const slangWindows = deps.slangWindows;
  const slangExtractionCooldowns = deps.slangExtractionCooldowns;
  const slangSubmitTimes = deps.slangSubmitTimes;
  const wakeConfigUpdatedKeys = deps.wakeConfigUpdatedKeys;
  const markReadCalledKeys = deps.markReadCalledKeys;
  const wakeConfigMissCount = deps.wakeConfigMissCount;
  const socialV2 = deps.socialV2;
  const api = deps.api;
  const FOOD_CFG = deps.FOOD_CFG;
  const QUEUE_MAX = deps.QUEUE_MAX;
  const QUEUE_HINT_COOLDOWN_MS = deps.QUEUE_HINT_COOLDOWN_MS;
  const enqueueForRetry = deps.enqueueForRetry;
  const convKey = deps.convKey;
  const allowed = deps.allowed;
  const EPISODE_DIR = deps.EPISODE_DIR;
  const readRoleState = deps.readRoleState;
  const STATE_DIR = deps.STATE_DIR;
  const appendActivity = deps.appendActivity;
  const forgetAgentToken = deps.forgetAgentToken;
  const saveState = deps.saveState;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const writeRoleState = deps.writeRoleState;
  const ROOT = deps.ROOT;
  const getSessionEpoch = deps.getSessionEpoch;
  const setSessionEpoch = deps.setSessionEpoch;
  const evaluateWakeTriggerV2 = deps.evaluateWakeTriggerV2;
  const DIRECTION_HINT = deps.DIRECTION_HINT;
  const MULTI_MSG_HINT = deps.MULTI_MSG_HINT;
  const SILENT_MARKER = deps.SILENT_MARKER;
  const ensureSession = deps.ensureSession;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getPending = deps.getPending;
  const getCurrentMode = deps.getCurrentMode;
  const getDshReady = deps.getDshReady;
  const getState = deps.getState;

  async function handleIncoming(kind, id, event, cfg) {
    const key = convKey(kind, id);
    // 白名单外只读好感记账（2026-11-23 补齐）：
    // 名单外会话照旧不进 agent —— 不建会话、不唤醒、不写二代未读队列、不进 prompt，
    // 但「名单外的人在这里夸她/骂她」这笔账该落在好感本上，否则她对外界的印象永远是空白。
    // deny 名单是硬拉黑：一句话都不记（cfg.deny 里的会话连好感都不碰）。
    // 只在非 closed-agent 模式下走：封闭模式只认 owner 私聊，不存在「名单外」概念。
    if (getCurrentMode() !== 'closed-agent' && !allowed(kind, id, cfg)) {
      const denied = (cfg.deny?.[kind] ?? cfg.deny?.[kind + 's'] ?? []).map(String).includes(String(id));
      if (!denied) {
        // 纯本地同步取字：不调 segmentsToText —— 那会解析引用（打 OneBot 接口）、
        // 转写语音（花钱），名单外消息不值得这个开销。取不到 text 段就当没听见。
        // Array.isArray 守卫：这条路对所有陌生会话开放，畸形事件不能连累整条入站处理。
        const outsideSegments = Array.isArray(event.message) ? event.message : [];
        const outsideText = outsideSegments
          .filter((seg) => seg?.type === 'text')
          .map((seg) => String(seg?.data?.text ?? ''))
          .join(' ')
          .trim();
        const outsideSender = event.sender?.card || event.sender?.nickname || String(event.user_id ?? '');
        if (outsideText && outsideSender) {
          updateAffinityForMessage(key, outsideSender, outsideText.slice(0, 500), false);
        }
      }
      log(`忽略未授权会话 ${key}（当前模式 ${getCurrentMode()}，来自 ${event.user_id}${denied ? '，deny 名单' : '，名单外仅记好感'}）`);
      return;
    }
    if (!modeAllowed(key, kind, id, cfg, getCurrentMode())) {
      // closed-agent 等模式下的兜底：连 favor 账都不记，直接放行丢弃。
      log(`忽略未授权会话 ${key}（当前模式 ${getCurrentMode()}，来自 ${event.user_id}）`);
      return;
    }
    // 阶段 1（2026-12-05）：QQ 授权会话来消息 → 运行态 venue=qq。
    // 四场所读写同一份 getState()/shared-runtime-getState().json；写失败只记日志，绝不拦回消息。
    try {
      noteRuntimeVenue(cfg.socialV2?.runtimeStateFile, 'qq', {
        at: Date.now(), source: 'qq-message'
      });
    } catch (error) { log(`[运行态] venue 写入失败（忽略）：${error?.message ?? error}`); }
    const resolveAtName = async (qq) => {
      // 只有群聊才需要把 @QQ号 解析成群名片/昵称；私聊没有群成员概念
      if (kind !== 'group') return null;
      return resolveGroupMemberName(event.group_id, qq);
    };
    const resolveReply = (messageId) => resolveReplyInfo(kind, id, messageId, event.self_id);
    // textContent 带引用对象信息，供 DSH 判断“这句话在对谁说”；
    // plainContent 只保留当前消息自己的文字，用于命令/指向性判断，避免被引用原文干扰。
    // 语音转写通道：两次解析共用同一条 OneBot HTTP 通道（按本账号查 media.db）。
    // 第二次（plainContent）会命中 voice-asr 的 file 缓存，不会重复调 ASR 花钱。
    // voiceSpeaker 用 QQ 号（不是昵称）：昵称会改，音色档案要跟着人走一辈子。
    const voiceSpeaker = event.user_id != null ? String(event.user_id) : '';
    const textContent = await segmentsToText(event.message ?? [], { resolveAtName, resolveReply, translateVoice: onebotHttpAction, voiceSpeaker });
    const plainContent = await segmentsToText(event.message ?? [], { resolveAtName, includeReply: false, translateVoice: onebotHttpAction, voiceSpeaker });
    // 群聊临时借手（2026-11-28）：老大在群里说「打开/启动 XX」时挂 10 分钟租约，别人说不挂。
    // 放在这里而不是发消息时：入站这一层才拿得到真实发送者 QQ 号，判断「是不是管理员」不能靠昵称。
    try { maybeGrantDesktopLease(key, kind, event.user_id, plainContent); } catch (error) { log(`[手] 租约判定异常（忽略）：${error?.message ?? error}`); }
    // 2026-12-14 夜（ADR-0073）：实时入站原句旁路。补历史那条只在"上线"时触发，
    // 一轮最多几十条；真正的日常原话在这里——plainContent 就是对方刚说的那句话。
    // 只记对方说的（自己号发的跳过），存了不进提示词，纯粹旁路；写盘失败一律吞掉。
    if (cfg.memoryEpisode?.enabled !== false) {
      try {
        const rawIn = String(plainContent || '').trim();
        const fromSelf = event.self_id != null && String(event.user_id) === String(event.self_id);
        if (!fromSelf && rawIn.length >= 6) {
          appendEpisodeRow(EPISODE_DIR, { text: rawIn, source: 'qq-live', key, at: Date.now() });
        }
      } catch { /* 旁路坏了不挡入站 */ }
    }

    const mediaList = extractMediaFromSegments(event.message ?? []);
    const messageRef = String(event.message_id ?? event.msg_id ?? event.message_seq ?? '');
    const seqRef = event.message_seq != null ? String(event.message_seq) : '';
    const refsToStore = [...new Set([messageRef, seqRef].filter(Boolean))];
    if (refsToStore.length > 0 && mediaList.length > 0) {
      let mediaByRef = messageMediaStore.get(key);
      if (!mediaByRef) {
        mediaByRef = new Map();
        messageMediaStore.set(key, mediaByRef);
      }
      for (const ref of refsToStore) mediaByRef.set(ref, mediaList);
      // 防止无限增长：超过上限时删除最旧一条（Map 保持插入序）
      while (mediaByRef.size > MAX_MEDIA_STORE_PER_KEY) {
        const oldestKey = mediaByRef.keys().next().value;
        if (oldestKey === undefined) break;
        mediaByRef.delete(oldestKey);
      }
    }

  // 引用对象是机器人自己时，视为直接对 AI 说（即使当前文字没有 @/关键词）。
    // 因此必须先解析 quoteTargetIsSelf 再做空文本过滤，避免“只引用不附文”被漏掉。
    const quoteTargetIsSelf = await isQuoteTargetSelf(event.message ?? [], kind, id, event.self_id);
    if (!isSessionAllowedInCurrentMode(key)) return;
    if (!plainContent && !quoteTargetIsSelf) return;
    const isOwner = String(event.user_id) === String(cfg.ownerQQ ?? '');
    const roleState = readRoleState();

    // 进程结束审批：只认老大本人的私聊（群里的「同意」不生效，也不吞消息）。
    // 放在 getPending() 之前——这是桥接自己的审批，不归模型管。
    if (isOwner && kind === 'private' && String(id) === String(cfg.ownerQQ ?? '')) {
      if (await handleProcessVerdict(plainContent, key)) return;
    }
    // 撤回：老大说「撤回」/「/撤回」时，找这个会话最近一条还在窗口内的消息，走平台 delete_msg。
    if (isOwner && /^\/?撤回(?:刚才那条|上一条|刚才|一下)?[。.!！]?$/.test(plainContent.trim())) {
      const hit = latestRecallable(STATE_DIR, { target: String(id), channel: 'qq', at: Date.now() });
      if (!hit.found) {
        await sendToQQ(key, '现在没有可以撤回的消息（可能已经超过撤回窗口，或者那条不是我发的）。');
        return;
      }
      const taken = await takeBack(STATE_DIR, { messageId: hit.messageId, at: Date.now(), unsend: onebotDeleteMessage }, { cfg });
      await sendToQQ(key, taken.ok ? '撤回了。' : '撤回失败：' + taken.reason);
      return;
    }

    // 若该会话有挂起的提问/审批，先当作回答处理（用当前消息自己的文字，不含引用原文）。
    // 审批只有管理员消息会被消费；群友消息不能因为“审批挂起”而被吞掉，应继续走正常处理。
    const p = getPending().get(key);
    if (p && (p.kind === 'question' || isOwner)) {
      await handlePendingAnswer(p, plainContent, key, isOwner);
      return;
    }
    // 工具授权令牌：老大本人说「授权 <工具> 10分钟」才签，群友说「同意」不算。
    if (isOwner && handleToolAuthCommand(plainContent, key, isOwner)) return;
    // 挂起请求：老大回「同意/拒绝」，只对当前 getPending() 的工具签一次令牌。
    if (isOwner && handleToolAuthVerdict(plainContent, key, isOwner)) return;
    // 欲望申请审批：DSH 的工具审批优先；没有 DSH 挂起时，才看老大这句是不是在回她的申请。
    if (isOwner && await handleDesireVerdict(plainContent, key, isOwner)) return;

    // 静默模式：群友消息不投递给 agent（只记录）；管理员消息照常
    if (roleState.mode === 'silent' && !isOwner) {
      appendActivity(`${key}（静默模式）群友 ${event.user_id}：${textContent.slice(0, 80)}`);
      log(`静默模式，忽略群友消息 ${key}`);
      return;
    }

    // 控制类话语：仅管理员（ownerQQ）可下达；群友触发直接拦截
    if (!isOwner && /进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(plainContent)) {
      await sendToQQ(key, '角色切换仅管理员可在管理端操作，群内不支持。');
      return;
    }

    // 管理命令：仅管理员（ownerQQ）可用，且由桥接直接执行（硬性，不经过模型）
    if (await createOwnerCommands({
      sendToQQ,
      log,
      state: getState(),
      modelAppliedSessions,
      reverse,
      collectors,
      sendToolSucceededSessions,
      pendingSendToolCalls,
      v2TurnStartAt,
      turnLeaseNoted,
      toolCallNames,
      social,
      pending: getPending(),
      cancelPendingEntry,
      queued,
      queuedHintAt,
      sessionPromises,
      drainPromptQueue,
      messageMediaStore,
      slangWindows,
      slangExtractionCooldowns,
      slangSubmitTimes,
      cancelSocialTimers,
      clearSocialV2Timers,
      dropPendingWakeKey,
      wakeConfigUpdatedKeys,
      markReadCalledKeys,
      wakeConfigMissCount,
      forgetAgentToken,
      socialV2,
      seenForwardIds,
      saveSocialV2State,
      saveState,
      withTimeout,
      api,
      DSH_CONTROL_TIMEOUT_MS,
      canArchiveSession,
      allowed,
      readRoleState,
      writeRoleState,
      sanitizeRoleName,
      roleState,
      ROOT,
      groupBudgetOf,
      todayFeed,
      getSocialV2State,
      begCooldownRemainOf,
      countBegsToday,
      FOOD_CFG,
      describeCooldown,
      parseFeedCommand,
      recordFeed,
      ownerTodoView,
      markOwnerTodoDone,
      bumpSessionEpoch: () => setSessionEpoch(getSessionEpoch() + 1)
    })({ key, kind, id, plainContent, isOwner, cfg })) return;

    // 二代仿真模式（reserved2）：唤醒调度
    if (createReserved2Inbound({
      isDuplicateInbound,
      log,
      appendSocialV2Message,
      extractForwardIds,
      feedSlangWindow,
      socialV2,
      appendActivity,
      getSocialV2State,
      lastSpeakerQq,
      updateAffinityForMessage,
      updateEmotionForMessage,
      recordRelationshipSignals,
      absorbPendingTopic,
      FOOD_CFG,
      detectRedPacket,
      saveSocialV2State,
      todayFeed,
      recordFeed,
      scheduleWakeV2,
      evaluateWakeTriggerV2,
      getCurrentMode: () => getCurrentMode()
    })({ key, kind, event, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList })) return;

    // 黑话学习素材：只从群聊普通消息进入滚动窗口（命令/角色控制语不学；只学当前消息自己的文字，不学引用原文）
    if (kind === 'group') {
      feedSlangWindow(key, event.sender?.card || event.sender?.nickname || String(event.user_id), plainContent);
    }

    // 角色扮演提示注入（仅注入给 agent，不影响群友之间的正常对话语义）
    // 2026-11-24：改成增量注入（首轮全量，之后只留一行指针），省下每轮 1.5 万字。
    // 见 roleHintForTurn：同一条消息里被问多次只记一轮账。
    const roleHint = roleHintForTurn(key);

    // 群聊里带发送者信息，私聊不用；角色提示注入到消息开头（agent 可见）；
    // 管理员消息带身份标记（供 agent 识别，但其权限仍受工具面硬限制）
    const promptText = (roleHint ? roleHint + '\n\n' : '')
      + (isOwner ? '【管理员】' : '')
      + (kind === 'group'
        ? `${event.sender?.card || event.sender?.nickname || String(event.user_id)}：${textContent}`
        : textContent)
      + mediaHintFor(key, messageRef, mediaList);

    appendActivity(`${key} ${isOwner ? '管理员' : '群友'} ${event.sender?.nickname || event.user_id}：${textContent.slice(0, 80)}`);

    // 仿真群友模式：reserved 走状态机（观望/活跃/试探/退场）
    if (await createSocialLegacyInbound({
      isSocialEnabled,
      appendRecentMessage,
      isImageMedia,
      fetchMediaData,
      autoRememberViewed,
      absorbPendingTopic,
      socialState,
      log,
      appendSummary,
      triggerActiveDurationExit,
      mediaHintFor,
      scheduleSocialReply,
      isDirectAddress,
      social,
      decideWake,
      WAKE_SCENES,
      wakeScoreConfig,
      pendingTopicsFor,
      createTurnGate,
      turnGates,
      formatScoreLine,
      enterActive,
      speakerLabelOf,
      DIRECTION_HINT,
      pronounHintFor,
      buildContextBlock,
      MULTI_MSG_HINT,
      SILENT_MARKER,
      deliverPrompt
    })({ key, kind, event, cfg, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList, messageRef, roleHint }) === 'handled') return;

    // DSH 重启容错：DSH 不可用时消息入队（不丢），恢复后自动补投
    if (!getDshReady()) {
      const items = queued.get(key) ?? [];
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, media: mediaList });
      queued.set(key, items);
      const now = Date.now();
      if ((queuedHintAt.get(key) ?? 0) + QUEUE_HINT_COOLDOWN_MS < now) {
        queuedHintAt.set(key, now);
        await sendToQQ(key, '⏳ 系统服务重启中，消息已排队，恢复后自动处理。');
      }
      log(`DSH 不可用，消息入队 (${key})`);
      return;
    }

    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      if (String(error?.message ?? error).includes('会话创建期间已重置')) {
        enqueueForRetry(key, promptText, { media: mediaList });
        return;
      }
      throw error;
    }
    let content = [{ type: 'text', text: withSlangContext(promptText, key) }];
    if (Array.isArray(mediaList) && mediaList.length > 0) {
      const imageParts = await resolveMediaList(mediaList, key);
      const hasImage = imageParts.some((p) => p?.type === 'image');
      const visionOk = await ensureTurnModel(sessionId, key, hasImage);
      const usable = visionOk ? imageParts : imageParts.filter((p) => p?.type !== 'image');
      content = [{ type: 'text', text: withSlangContext(promptText, key) }, ...usable];
    } else {
      await ensureTurnModel(sessionId, key, false);
    }
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    const accepted = await api.sessions.prompt({
      sessionId,
      mode: 'queue',
      content
    });
    if (!accepted.result.ok) {
      const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
      const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
      if (isModelSideReject(errText)) {
        logThrottled(`reject:${key}`, 60_000, `⚠️ 投递被拒（模型侧，已静默不转发）(${key})：${errText.slice(0, 120)}`);
        return;
      }
      recordDeliveryFailure(key, safeErrText);
      if (isOwnPrivateKey(key) && shouldNoticeDelivery(key, safeErrText)) await sendToQQ(key, `⚠️ 消息未被接受：${safeErrText}`);
      else if (isOwnPrivateKey(key)) logThrottled(`reject:${key}`, 60_000, `⚠️ 同类投递失败已折叠（5 分钟内只提示一次）（${key}）：${safeErrText.slice(0, 160)}`);
      else logThrottled(`reject:${key}`, 60_000, `⚠️ 投递失败已静默（第三方会话，见管家「消息投递」）(${key})：${safeErrText.slice(0, 160)}`);
      return;
    }
    if (accepted.result.value.command) {
      // 斜杠命令直接有结果，不走模型
      if (accepted.result.value.command.text) await auditAndSend(key, mdToPlain(accepted.result.value.command.text));
      return;
    }
    if (cfg.ackMessage && getCurrentMode() !== 'reserved2') await sendToQQ(key, cfg.ackMessage);
    log(`已投递 ${key}: ${promptText.slice(0, 80)}${promptText.length > 80 ? '…' : ''}`);
  }

  return handleIncoming;
}
