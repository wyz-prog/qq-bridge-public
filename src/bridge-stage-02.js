import * as stageNS02b from './bridge-stage-02b.js';
import { createSession } from './bridge-session.js';
import { annotateSameText, withoutSelfLines } from './social/context-provenance.js';
import { isMineMessage } from './pure-helpers.js';
import { loadTopics as loadPendingTopics, TOPIC_DEFAULTS, revalidateTopics, saveTopics as savePendingTopics, topicsForKey, extractTopicCandidates, mergeTopics } from './pending-topics.js';
import { log } from './bridge-log.js';
import { createWakeScoreConfig } from './bridge-wake-score-config.js';
import { SCORE_DEFAULTS as WAKE_SCORE_DEFAULTS } from './wake/wake-score.js';
import { FOLLOWUP_DEFAULTS as FOLLOWUP_DEFAULTS_V, buildFollowupPlan } from './followup-lib.js';
import { createTryFollowUp } from './bridge-followup.js';
import { recordFollowUpShadow, normalizeSpeakerIdsV2, getInitialPrompt, localClockText } from './bridge-islands-peel-2.js';
import { buildFollowUpPrompt, lookupMemberUid } from './bridge-pure-utils-more.js';
import { createAbsorbPendingTopic } from './bridge-absorb-pending-topic.js';
import { createIsDuplicateInbound } from './bridge-is-duplicate-inbound.js';
import { inboundSeen, seenForwardIds, initialPrompts } from './bridge-state.js';
import { defaultWakeConfigV2 as _defaultWakeConfigV2, fatigueTierV2 as _fatigueTierV2 } from './social/social-wake-config.js';
import { createRefreshEmotionTierV2 } from './bridge-refresh-emotion-tier-v2.js';
import { createAutoSleepFromEmotionV2 } from './bridge-auto-sleep-from-emotion-v2.js';
import { createLoadSocialV2State } from './bridge-social-load.js';
import { default as fs } from 'node:fs';
import { default as crypto } from 'node:crypto';
import { createConversationStateBuilder } from './bridge-socialv2-state-shape.js';
import { normalizeImpressionMap } from './impression-trait.js';
import { sanitizeForwardId } from './forward.js';
import { default as path } from 'node:path';
import { default as os } from 'node:os';
import { reportSocialV2FieldGap, speakerLabelOf, pronounHintFor } from './bridge-islands-peel-1.js';
import { createLoadInitialPrompts } from './bridge-load-initial-prompts.js';
import { normalizeInitialPromptText, clearPendingWakeDrainV2, isPrivateKey } from './bridge-pure-utils-misc.js';
import { createFormatInitialPromptV2 } from './bridge-format-initial-prompt-v2.js';
import { truncateText } from './md-to-plain.js';
import { createMemoryAffect } from './memory/memory-affect.js';
import { createMemoryFormat } from './bridge-memory-format.js';
import { createMemoryDomain } from './memory/memory-domain.js';
import { resolveEmotionConfig } from './emotion/emotion-lib.js';
import { compactModelMessage, describeAge } from './qq-model-view.js';
import { decayTopics, inferTopicExpiry, memoryStrength, reinforceMemory, resolveForgetConfig, topicLabel, topicSimilarity } from './memory/memory-forgetting.js';
import { isSystemNotice } from './system-notice.js';
import { looksLikeDrafting } from './reply/reply-quality.js';
import { readThroughSeqV2, isDirectedAtAi } from './bridge-pure-utils.js';
import { createIsDirectAddress } from './bridge-is-direct-address.js';
import { createIsMustReplyText } from './bridge-is-must-reply-text.js';
import { createRecordRelationshipSignals } from './bridge-record-relationship-signals.js';
import { classifyMessage } from './affinity/affinity-lib.js';
import { createAppendSummary } from './bridge-append-summary.js';
import { createBuildBatchPrompt } from './bridge-build-batch-prompt.js';
import { createDrainPendingWakeV2 } from './bridge-drain-pending-wake-v2.js';
// 阶段函数：runStage02（原 D:/qq-bridge-split/src/bridge.js L10480~L11965，共 1486 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage02(scope) {
scope.SESSION_TITLE_CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
  // DSH 自动标题的形态（用来判断「这个标题是不是我们该接管的人造默认值」）。
  scope.DSH_AUTO_TITLE_RE = /^(?:【当前时间】|\[当前时间\]|新会话|New session|Untitled|session-)/i;

  // readSessionTitleCache 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-write-session-title-cache.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.writeSessionTitleCacheImpl = null;
  // writeSessionTitleCache 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 问网关要账号名。查不到返回 ''（调用方决定是否沿用旧名）。 */
  // 函数体已搬到 src/bridge-fetch-peer-display-name.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fetchPeerDisplayNameImpl = null;
  // fetchPeerDisplayName 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // resolveSessionTitle 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 给会话改名。**永不抛错** —— 命名是体验优化，不能反过来卡住会话创建。
   * @returns 实际生效的标题（没改返回 ''）
   */
  // 函数体已搬到 src/bridge-apply-session-title.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.applySessionTitleImpl = null;
  // applySessionTitle 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 启动对账：把「已经建好但标题还是默认值」的活跃会话改成账号名。
   *
   * 必要性：修好建会话时的命名只对**以后**生效，老大现在列表里那几个同名会话
   * 不会自己变。这里在 DSH 就绪后跑一轮，只动「默认标题」或「我们自己上次设的名字」，
   * 人工在 GUI 里改过的标题一律不碰（除非 force）。
   */
  // 函数体已搬到 src/bridge-reconcile-session-titles.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.reconcileSessionTitlesImpl = null;
  // reconcileSessionTitles 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数



  ({ ensureSession: scope.ensureSession } = createSession({
    sessionPolicy: scope.sessionPolicy,
    isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode,
    isCurrentSession: scope.isCurrentSession,
    retireSession: scope.retireSession,
    ensureChatModel: scope.ensureChatModel,
    modePreset: scope.modePreset,
    applySessionTitle: scope.applySessionTitle,
    archiveRetiredGroupSessions: scope.archiveRetiredGroupSessions,
    sessionCreateAttemptAt: scope.sessionCreateAttemptAt,
    sessionPromises: scope.sessionPromises,
    SESSION_CREATE_THROTTLE_MS: scope.SESSION_CREATE_THROTTLE_MS,
    cfg: scope.cfg,
    dshPresetIds: () => scope.dshPresetIds,
    api: scope.api,
    sessionBornAtMap: scope.sessionBornAtMap,
    reverse: scope.reverse,
    STATE_DIR: scope.STATE_DIR,
    withTimeout: scope.withTimeout,
    DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS,
    saveState: scope.saveState,
    getSessionEpoch: () => scope.sessionEpoch,
    getCurrentMode: () => scope.currentMode,
    getState: () => scope.state,
    setSessionEpoch: (v) => { scope.sessionEpoch = v; },
    setCurrentMode: (v) => { scope.currentMode = v; },
    setState: (v) => { scope.state = v; },
  }));
  scope.selfNickname = 'deepseek'; // 机器人昵称（小写；启动时从网关获取，识别"被提到"用）
  // 给 agent 看的身份（保留原始大小写）与机器人自己的 QQ 号。
  // 为什么必须单独存：消息里只有 "@樰" 这一串文本，agent 没有任何途径知道"樰"就是它自己，
  // 于是会把 @自己 当成 @别人、已读不回（issue #29）。昵称与 QQ 号要显式写进 prompt。
  scope.selfDisplayName = '';
  scope.selfUserId = '';
  scope.SILENT_TURN_TIMEOUT_MS = 300000; // 摘要静默名额 5 分钟未消费则作废，避免吞掉后续正常回复
  scope.social = {
    states: new Map(),             // key -> { phase: 'idle'|'active'|'probing'|'exiting', lastCheckAt, nextCheckAt, lastActiveMessageAt, activeEnteredAt, activeDeadlineAt, activeExitAt, probeDeadline }
    recentMessages: new Map(),     // key -> [{sender, text, time}]（最近消息窗口，AI 的"持续感知"）
    pendingSummaries: new Map(),   // key -> { items: [{sender, text, time}], since }（观望期未参与消息）
    silentContext: new Map(),      // key -> [{sender, text, time}]：选择性沉默但"已看到未回应"的消息，下次投递时带给模型
    loopTimer: null,
    silentTurns: new Map(),        // sessionId -> { id, ts }[]：待静默的摘要 turn 队列（FIFO + 超时回收）
    pendingTimers: new Map(),      // key -> Set<timerId>：社交排程中尚未触发的定时器
    exitingSessions: new Set()     // sessionId：当前正在等待“活跃超时退场”发言完成的 DSH 会话
  };

  // ── 「该不该开口」评分器 + 待续话题（2026-11-20）───────────────────────
  // 待续话题独立落 state/pending-topics.json，**不塞 social-v2.json**：
  // 那是显式字段白名单，多一个字段就多一处「忘了同步 save/load 就静默丢失」的风险。
  // 这里坏了最多丢几个候选，不影响会话状态。
  let pendingTopics = loadPendingTopics(scope.STATE_DIR);
  // 待续话题配置（2026-11-24）：默认全用 TOPIC_DEFAULTS；目前唯一开关是 revisitableOnly（可回访性闸，默认关）。
  // 打开方式：config.json > social.pendingTopics.revisitableOnly = true（改完重启桥接）。
  function pendingTopicsConfig() {
    const raw = scope.cfg.social?.pendingTopics ?? {};
    return { ...TOPIC_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  }
  // 启动即体检（2026-11-22）：表里可能有按**旧判据**进来的条目（群聊玩笑）。
  // 判据收紧了，但旧条目不会自己消失——不扫一遍，回访/主动开口照样拿玩笑去起话头。
  // 纯正则重放、不调模型，几百条也就几十毫秒，放在启动路径上完全可接受。
  try {
    const rv = revalidateTopics(pendingTopics, { config: pendingTopicsConfig() });
    if (rv.dropped.length) {
      log(`[待续话题] 启动体检：移除 ${rv.dropped.length} 条（按当前判据已不算待续），保留 ${rv.kept.length} 条`);
      for (const d of rv.dropped.slice(0, 5)) log(`[待续话题]  − ${d.key} 「${String(d.topic).slice(0, 24)}」${d.dropReason}`);
      pendingTopics = rv.kept;
      savePendingTopics(scope.STATE_DIR, pendingTopics);
    }
  } catch (error) {
    log('[待续话题] 启动体检失败（保留原表）:', error?.message ?? error);
  }
  let pendingTopicsSavedAt = 0;
  const PENDING_TOPICS_SAVE_MS = 60_000; // 抽取很频繁，落盘按分钟节流
  // 生效配置：允许 config.json 只写想改的那几项（浅合并，scenes 逐场景合并）
  // 函数体已搬到 src/bridge-wake-score-config.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let wakeScoreConfigImpl = null;
  function wakeScoreConfig(...args) {
    if (!wakeScoreConfigImpl) wakeScoreConfigImpl = createWakeScoreConfig({ WAKE_SCORE_DEFAULTS: WAKE_SCORE_DEFAULTS, cfg: scope.cfg });
    return wakeScoreConfigImpl(...args);
  }
  scope.wakeScoreConfig = wakeScoreConfig;
  function pendingTopicsFor(key) {
    return topicsForKey(pendingTopics, key);
  }
  scope.pendingTopicsFor = pendingTopicsFor;
  function flushPendingTopics(force = false) {
    const now = Date.now();
    if (!force && now - pendingTopicsSavedAt < PENDING_TOPICS_SAVE_MS) return;
    pendingTopicsSavedAt = now;
    savePendingTopics(scope.STATE_DIR, pendingTopics);
  }

  // ── 对话后回访（2026-11-22 接上主链路，默认 shadow 只记账）────────────────────
  // 「聊完之后回去补一句」是 afterthoughts 那一类人味，但也是唯一会主动找人的功能，
  // 所以它的开关必须能被配置单独关掉，且默认只记账不开口。
  function followupConfig() {
    const raw = scope.cfg.social?.followup ?? {};
    return { ...FOLLOWUP_DEFAULTS_V, ...(raw && typeof raw === 'object' ? raw : {}) };
  }


  /**
   * 回访判定 + （live 模式才）真开口。
   *
   * 关键：**它不设唤醒、不改 wakeConfig**，只是一次普通投递——所以不会和 preSleep
   * 沉睡闸抢"何时开口"（上一版把它当成上线门槛，是判断错了）。
   * 同一会话有 cooldownMs 冷却，影子/真开口两种结果都落盘 `state/followup-shadow.jsonl`。
   */
  // 函数体已搬到 src/bridge-followup.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let tryFollowUpImpl = null;
  function tryFollowUp(...args) {
    if (!tryFollowUpImpl) tryFollowUpImpl = createTryFollowUp({ buildFollowupPlan: buildFollowupPlan, recordFollowUpShadow: recordFollowUpShadow, log: log, buildFollowUpPrompt: buildFollowUpPrompt, followupConfig, pendingTopicsFor: scope.pendingTopicsFor, enterActive: scope.enterActive, scheduleSocialReply: scope.scheduleSocialReply, cfg: scope.cfg });
    return tryFollowUpImpl(...args);
  }

  /**
   * 回访影子日志。为什么单独一个文件：判定每分钟每个会话都跑一次，
   * 写 bridge.log 会把真正的告警淹掉。超过 4MB 滚一份旧的（只留一代）。
   */


  /** 从一条入站消息里抽「待续的事」并并入内存表（不落盘，由 flush 节流）。 */
  // 函数体已搬到 src/bridge-absorb-pending-topic.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let absorbPendingTopicImpl = null;
  function absorbPendingTopic(...args) {
    if (!absorbPendingTopicImpl) absorbPendingTopicImpl = createAbsorbPendingTopic({ extractTopicCandidates: extractTopicCandidates, mergeTopics: mergeTopics, log: log, pendingTopicsConfig, flushPendingTopics, pendingTopics, getPendingTopics: () => pendingTopics, setPendingTopics: (v) => { pendingTopics = v; }});
    return absorbPendingTopicImpl(...args);
  }
  scope.absorbPendingTopic = absorbPendingTopic;

  // ── 二代仿真模式（reserved2）运行时状态与唤醒配置 ────────────────────────
  scope.socialV2 = {
    conversations: new Map(), // key -> state
    paused: false, // 控制台可暂停整个二代 AI 活动（停止唤醒/等待）
  };


  const INBOUND_SEEN_TTL_MS = 10 * 60 * 1000;
  const INBOUND_SEEN_MAX = 2000;
  // 函数体已搬到 src/bridge-is-duplicate-inbound.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let isDuplicateInboundImpl = null;
  function isDuplicateInbound(...args) {
    if (!isDuplicateInboundImpl) isDuplicateInboundImpl = createIsDuplicateInbound({ inboundSeen: inboundSeen, INBOUND_SEEN_TTL_MS, INBOUND_SEEN_MAX });
    return isDuplicateInboundImpl(...args);
  }
  scope.isDuplicateInbound = isDuplicateInbound;

  // 归一化“指定群友发言唤醒”名单：只保留正整数 QQ 号、去重、上限 20；
  // undefined/null 视为不启用。实现见 social-wake-rules.js（已单测）。


  // triggers 的**唯一**合法字段集合。写入与加载都按它过滤：
  // 旧写法 `{...current.triggers, ...inputTriggers}` 会把模型传来的任意键原样并入、
  // 持久化、再由 qq_get_prompt 原样回给模型（每次请求都带着），等于给了一个
  // 「用 1MB 垃圾键把状态文件与每轮 prompt 撑大」的入口。
  scope.WAKE_TRIGGER_KEYS = Object.freeze(['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability', 'voice']);
  // pickWakeTriggersV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 纯函数在 social-wake-config.js（已单测）；这里只喂闭包里的配置与时钟。
  function defaultWakeConfigV2() {
    return _defaultWakeConfigV2(scope.cfg.socialV2?.wake ?? {}, Date.now());
  }
  scope.defaultWakeConfigV2 = defaultWakeConfigV2;

  // 把“仍使用默认唤醒配置”的会话刷新为当前推荐/默认参数。
  // 只有 confirmedBy === 'default' 的会话才会被刷新；AI 或管理员显式设置过的（set_wake_config / mark_read）不会被覆盖。
  // refreshDefaultWakeConfigV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 保存推荐/默认参数后，把所有仍使用默认配置的会话同步到新默认值。
  // 函数体已搬到 src/bridge-refresh-all-default-wake-configs-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.refreshAllDefaultWakeConfigsV2Impl = null;
  // refreshAllDefaultWakeConfigsV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 沉睡前强制观察窗口：防止 AI 聊两句就立刻潜水。
  // 新规则：每次设置潜水/下一次唤醒前，AI 必须先进入一次“沉睡前观察”（qq_wait_for_messages(timeoutMs=preSleepWaitMs)）。
  // - 观察期间没人说话 → 可以设置唤醒并沉睡（preSleepWaitSatisfiedAt）。
  // - 观察期间有人发了新消息 → 等待工具会把新消息带回给 AI（preSleepWaitObservedAt）；
  //   AI 看过新消息后若判断没必要参与，可以直接沉睡；若参与了（发送/拍一拍），则下次想睡需重新观察。
  // 显式道别正则与「最后一条入站是否道别」的判定都在 social-wake-rules.js（已单测）。

  // 文案在 social-resident-prompt.js；这里只喂闭包里的配置与时钟。
  // describePreSleepBlock 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /**
   * 驻留回合预算（2026-10-29）。
   *
   * 老大原话：「让他被唤醒一次可以进行多次回复，等到了消息接收阈值或没人说话了再沉睡」。
   * 原来的模型是一轮唤醒 = 一次回复 = 立刻想收尾，群里每分钟 15~25 条新消息，
   * 于是每轮都在追上一轮没看完的旧账（实测水位落后 226 条），表现为「回复很久之前的话题」，
   * 而且轮与轮之间要靠 pendingWake 排队，形成「会话繁忙，暂存唤醒原因」的刷屏。
   *
   * 现在是：一次唤醒 = 一段驻留，期间可以连续 wait → 看到新消息 → 回，
   * 允许收尾（沉睡）的条件（2026-10-30 老大定的新口径）：
   *   · **安静满观察窗口**（preSleepWaitMs，默认 90 秒）—— 这就是「沉睡前观察」：
   *     不是一没人说话就睡，而是先安静观察一个窗口，确认真的没人再收尾；
   *   · 显式配了 maxIncoming / maxMs 且到量（配 0 = 不限，默认就是不限）；
   *   · hardMaxMs 兜底（默认 50 分钟，防孤儿回合，配 0 可关）。
   *
   * 2026-10-31 口径修正（老大原话）：「一直观察不就导致任务堆积了吗？直接设置
   *   一次最多回多少次、最多接收多少条、持续多少时间、沉默多久——满足任何一条就结束」。
   *
   *   之前把条数/时长上限**全部关掉**（配 0 = 不限），收尾只剩「安静观察满 90 秒」这一条路。
   *   热群里这条永远凑不满（消息几秒一条），于是回合没有确定性终点 → 她反复「观察→接话→
   *   观察作废→再观察」，任务越堆越多。当初关掉上限是为了避免「回两三条就被迫下班」，
   *   但那是把上限设太小的错，不是上限本身的错。
   *
   *   现在四维预算全部可配且默认给到宽松但明确的值，满足任意一条即收尾：
   *     · maxSent     本轮最多回多少条（默认 30，见 config.json）
   *     · maxIncoming 本轮最多收多少条消息（默认 300，见 config.json）
   *     · maxMs       本轮最多持续多久（默认 25 分钟，见 config.json）
   *     · idleMs      沉默多久算没人说话（默认 45 秒，配合沉睡前观察窗口用）
   *
   *   2026-10-31 再放宽一轮（老大：「收多少也再提高一轮」）：150 → 300 条、
   *   回数 20 → 30 条、时长 15 → 25 分钟、兜底 40 → 50 分钟（仍小于 turnHardLimitMs）。
   *   目的是进一步减少每轮的提示词注入次数：一轮能撑更久，就不必反复重新唤醒。
   *   值给得宽松，所以「聊两句就下班」不会发生；但每条都有确定终点，堆积也不会发生。
   *   成本仍靠每日群聊额度（groupBudgetOf）与熔断线兜。
   */
  // 规则本体在 social-wake-rules.js（已单测 + 进变异网）；这里只喂闭包里的 cfg。
  // residentBudgetV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 同上：搬走的是判定，留在原地的只有 cfg 注入。
  // 沉睡前还剩多久：实现在 social-wake-rules.js（含 2026-12-13 修的运算符优先级 bug）。


  // preSleepWaitBlockedV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 复读闸门接入点：把一批待发消息里「与自己最近发言逐字重复」的挑出来。
   *
   * 2026-10-29 00:40 线上实证的根治补丁之一。当时某个群连续 34 分钟四次「我还没睡」，
   * 引用的还是四条不同的消息——说明不是诚实重复作答，而是每轮 prompt 灌的未读几乎一样、
   * 于每轮吐出同一句。治本要改队列与唤醒配额（都不是一夜能改完的），
   * 这条闸门是贴着用户的最后兜底：**同一句话不许对着同一个会话连着复读。**
   *
   * 设计上刻意选「逐字重复才拦」而不是相似度阈值：群聊里复述他人是常态，
   * 相似度天然偏高，调松拦不住复读、调紧误伤正常附和，两边不讨好。
   *
   * 另一个刻意的选择：**能发的照发，只剔掉重复的**，而不是整批拒掉。
   * 整批拒掉会逼模型带着全量上下文重跑一轮去重写——一次复读就被放大成四轮计费；
   * 只剔重复则好句子不丢、也没有额外烧钱，模型从返回里的提示知道自己哪句被投丢了。
   *
   * @param {object}  p
   * @param {string}  p.key       会话 key
   * @param {Array<string>} p.messages 本次待发的文本
   * @param {object} [p.config]  配置对象，缺省时取闭包里的 cfg（便于离线测试注入）
   * @returns {{ messages: Array<string>, dropped: Array<{text:string, notice:string}> }}
   */
  // 函数体已搬到 src/bridge-apply-repeat-guard-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.applyRepeatGuardV2Impl = null;
  // applyRepeatGuardV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 「醒来说话」闸门：本轮唤醒时确实有新消息、却一条都没发，就不让直接收尾沉睡。
   * 返回空串表示放行，否则返回给模型的报错文案（其中包含 allowSilent 逃生口）。
   */
  // 函数体已搬到 src/bridge-speak-gate-block-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.speakGateBlockV2Impl = null;
  // speakGateBlockV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 防“永眠”：检查当前 WakeConfig 是否至少有一个可触发唤醒的途径；没有则重置为默认配置。
  // opts.skipSave=true 用于加载状态阶段，避免中途落盘覆盖尚未加载的会话。
  // 函数体已搬到 src/bridge-ensure-wakeable-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ensureWakeableV2Impl = null;
  // ensureWakeableV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 疲惫分级（2026-12-04，老大要「不同疲惫值在群里有不同表现」）：
   * 清醒 <35 / 轻度 ≥35 / 打盹 ≥55 / 真睡 ≥78。唤醒概率、环境冷却、话术提示都按档位走，
   * 且**只对群聊生效** —— 私聊（老大主号）永远不注入「想睡」，否则疲惫一高她就对着老大一直喊困。
   * 资料口径：临床嗜睡分级（轻度偶发困倦能自控 / 中度频繁打盹少言语效率降 /
   * 重度交谈中入睡反应迟钝），映射到四档行为而不是单一阈值。
   */
  function fatigueTierV2(key, st) {
    return _fatigueTierV2(key, st, scope.cfg.socialV2?.wake ?? {});
  }
  scope.fatigueTierV2 = fatigueTierV2;

  /** 群聊每 60s 才重读一次情绪账（snapshot 内部会惰性推进负荷），写进 st 供各闸门共用。 */
  // 函数体已搬到 src/bridge-refresh-emotion-tier-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let refreshEmotionTierV2Impl = null;
  function refreshEmotionTierV2(...args) {
    if (!refreshEmotionTierV2Impl) refreshEmotionTierV2Impl = createRefreshEmotionTierV2({ fatigueTierV2: scope.fatigueTierV2, cfg: scope.cfg, peopleEmotion: scope.peopleEmotion });
    return refreshEmotionTierV2Impl(...args);
  }
  scope.refreshEmotionTierV2 = refreshEmotionTierV2;

  /**
   * 情绪联动真睡（2026-12-04，同日改真人口径）：群聊夜间 + 真实疲惫≥78 → 自动真睡到早上。
   * 55~78 只打盹（降概率/拉长冷却/话术变短），不真睡。私聊不参与。
   * 时段走 cfg.socialV2.wake，缺省 23:00~07:00；阈值见 fatigueTierV2。
   */
  // 函数体已搬到 src/bridge-auto-sleep-from-emotion-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let autoSleepFromEmotionV2Impl = null;
  function autoSleepFromEmotionV2(...args) {
    if (!autoSleepFromEmotionV2Impl) autoSleepFromEmotionV2Impl = createAutoSleepFromEmotionV2({ log: log, saveSocialV2State: scope.saveSocialV2State, setupSleepTimerV2: scope.setupSleepTimerV2, cfg: scope.cfg });
    return autoSleepFromEmotionV2Impl(...args);
  }
  scope.autoSleepFromEmotionV2 = autoSleepFromEmotionV2;

  // 函数体已搬到 src/bridge-get-social-v2-state.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.getSocialV2StateImpl = null;
  // getSocialV2State 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-social-load.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let loadSocialV2StateImpl = null;
  function loadSocialV2State(...args) {
    if (!loadSocialV2StateImpl) loadSocialV2StateImpl = createLoadSocialV2State({ fs: fs, crypto: crypto, createConversationStateBuilder: createConversationStateBuilder, normalizeImpressionMap: normalizeImpressionMap, log: log, normalizeSpeakerIdsV2: normalizeSpeakerIdsV2, sanitizeForwardId: sanitizeForwardId, seenForwardIds: seenForwardIds, SOCIAL_V2_FILE: scope.SOCIAL_V2_FILE, readJsonSafe: scope.readJsonSafe, rememberAgentToken: scope.rememberAgentToken, defaultWakeConfigV2: scope.defaultWakeConfigV2, pickWakeTriggersV2: scope.pickWakeTriggersV2, checkSocialV2LoadCoverage, refreshDefaultWakeConfigV2: scope.refreshDefaultWakeConfigV2, ensureWakeableV2: scope.ensureWakeableV2, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2, saveSocialV2State: scope.saveSocialV2State , getSocialV2: () => scope.socialV2, getCfg: () => scope.cfg, getFOOD_CFG: () => scope.FOOD_CFG });
    return loadSocialV2StateImpl(...args);
  }

  // ── 房间钥匙：把小吉自己房间要用的会话令牌发布到她的 world 房间 ──────────────
  //
  // 背景（2026-10-28）：她在「小吉的家」（worlds/default/room，DSH 世界会话）里调
  // qq_get_recent_messages / qq_send_message 一律 403「必须携带有效的会话令牌」。令牌只出现在
  // QQ 那侧的唤醒提示里，而世界侧的 system prompt 由 dsh-world 拼（persona + world-prompt +
  // 我是谁），桥接没有向那边注入的通道。
  //
  // 做法：DSH 会按 cwd 向上加载 AGENTS.md 指令链，她的房间 cwd 正是 worlds/default/room ——
  // 于是桥接把令牌写进 room/AGENTS.md 的标记块里，令牌一变就同步（只改标记块，块外内容不动）。
  //
  // 发布范围（2026-10-28 修正）：**令牌是按会话 key 签发的，认 key 不通用**。
  // 最初只发布 owner 私聊一个 key，结果她在房间要把消息发到群里时，手上只有私聊令牌，
  // 拿它调群接口必然 403「agent token 无效」—— 看起来像整条通道坏了，实际是钥匙拿错了。
  // 所以现在按会话分节发布：owner 私聊 + config.allow.groups 里的每个群，各一节、各标各的 key。
  // 仍然**不发布别人的私聊**（allow.private 里非 owner 的那些）：房间是她和老大一对一的地方，
  // 别人的私聊内容不该经她的手。
  //
  // 安全边界：群令牌只能操作该群（agentTokenOk 按 key 校验），不会因为拿到群令牌就能碰别的会话。
  scope.ROOM_AGENTS_FILE = process.env.QQ_ROOM_AGENTS_FILE
    || path.join(os.homedir(), '.dsh', 'worlds', 'default', 'room', 'AGENTS.md');
  // 发布目标不止「小吉的家」：QQ 聊天工作区（D:/qq-bridge/state/agents）也跑在 DSH 里，
  // 它里面的会话要发消息同样需要令牌。两个文件都是 DSH 的指令文件、每次请求重读，
  // 所以写进去就能让**已有的老会话**用上新令牌，不必为了换令牌去新建会话。
  scope.TOKEN_AGENTS_FILES = [
    scope.ROOM_AGENTS_FILE,
    process.env.QQ_AGENTS_WORKSPACE_FILE || path.join(scope.STATE_DIR, 'agents', 'AGENTS.md'),
  ].filter(Boolean);
  scope.ROOM_TOKEN_BEGIN = '<!-- qq-token:begin 由桥接自动同步，勿手改本段 -->';
  scope.ROOM_TOKEN_END = '<!-- qq-token:end -->';
  scope.ROOM_TOKEN_MAX_KEYS = 8; // 防止群很多时把这段撑爆（每把钥匙约 40 字）
  scope.publishedRoomSignature = null;

  // roomTokenKey 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 房间要发布的会话 key 列表：owner 私聊打头，其后是每个允许的群。 */
  // 函数体已搬到 src/bridge-room-token-keys.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.roomTokenKeysImpl = null;
  // roomTokenKeys 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-room-token-block.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.roomTokenBlockImpl = null;
  // roomTokenBlock 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-sync-room-token-file.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.syncRoomTokenFileImpl = null;
  // syncRoomTokenFile 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-save-social-v2-state.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveSocialV2StateImpl = null;
  // saveSocialV2State 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 会话状态「落盘覆盖」自检（2026-11-16 老大：加个启动自检）。
   *
   * 背景：state/social-v2.json 用的是**显式字段白名单**，给会话加了内存字段却忘了同步
   * 保存/加载时，症状是「重启后行为退回初始值、相关流水一条都没有」，而且完全静默。
   * intimacyState 就这么丢过：平滑后的分数每次保存被抹掉，intimacy-history.jsonl 永远是空的，
   * 控制台看起来像这个功能没生效。
   *
   * 检查两个方向，每个字段每个进程只报一次（保存很频繁，不能每 3 秒刷一行）：
   *   ① 保存时：内存 st 有、落盘对象没有 → 这个字段重启后会丢；
   *   ② 加载时：文件里有、构造出的 st 没有 → 重启那一刻就丢，下次保存彻底消失。
   *
   * 忽略名单只放**按设计不落盘**的运行时字段（定时器句柄、本轮临时状态）和单独落盘的
   * seenForwardIds。以后新增运行时字段要顺手加进来 —— 被报出来不是误报，是提醒确认归属。
   */
  scope.SOCIAL_V2_CHECK_IGNORE = new Set([
    // 定时器句柄
    'pendingWakeTimer', 'sleepTimer', 'replyCheckTimer', 'proactiveTimer', 'rateLimitRetryTimer',
    'pendingWakeDrainTimer', // 2026-11-30 排队让位定时器句柄：纯运行时，重启后由新消息/守护重新挂
    // 本轮醒来的临时状态（每轮重算，不需要跨重启）
    'phase', 'pendingWakeReason', 'pendingWakeReasons', 'nextCheckAt', 'proactiveNextCheckAt',
    'probeDeadline', 'activeDeadlineAt', 'activeEnteredAt', 'activeExitAt', 'lastCheckAt',
    'lastActiveMessageAt', 'lastAmbientWakeAt', 'lastQuestionWakeAt', 'lastHistoryMessageTime',
    // 2026-12-05：recentSelfSent 已改为落盘（生成前预防的数据源），从忽略名单移出。
    'silentWakeStreak', 'staleProactiveNotedAt',
    // 复读闸门的跨轮计数（2026-11-17）：纯运行时，重启丢了也只是重新累计
    'repeatGuardBlocks',
    // 单独存 Map、不挂在 st 上（saveSocialV2State 里直接取 seenForwardIds.get(key)）
    'seenForwardIds'
  ]);

  // checkSocialV2SaveCoverage 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  function checkSocialV2LoadCoverage(key, raw, st) {
    for (const field of Object.keys(raw || {})) {
      if (field in st) continue;
      if (scope.SOCIAL_V2_CHECK_IGNORE.has(field)) continue;
      reportSocialV2FieldGap('load', key, field);
    }
  }

  scope.initialPromptsWritable = true;

  // initialPromptMaxChars 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 读取 state/initial-prompts.json。
   * 读不动/读坏时降级为「只读不写」（与 sessions.json、表情库、黑话库同一口径）：
   * 否则内存里的空映射会在下一次保存时把原文件覆盖掉，操作者写的内容永久丢失。
   */
  // 函数体已搬到 src/bridge-load-initial-prompts.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let loadInitialPromptsImpl = null;
  function loadInitialPrompts(...args) {
    if (!loadInitialPromptsImpl) loadInitialPromptsImpl = createLoadInitialPrompts({ fs: fs, log: log, normalizeInitialPromptText: normalizeInitialPromptText, initialPrompts: initialPrompts, initialPromptsWritable: scope.initialPromptsWritable , INITIAL_PROMPTS_FILE: scope.INITIAL_PROMPTS_FILE, canonicalV2Key: scope.canonicalV2Key, setInitialPromptsWritable: (v) => { scope.initialPromptsWritable = v; } });
    return loadInitialPromptsImpl(...args);
  }
  // 2026-12-17：搬到 stage-02 后它只活在函数作用域里，白盒 h.loadInitialPrompts 拿不到
  // （test-v2-initial-prompt 的「重启后从文件恢复」只能黑盒等）。挂到 S 上，行为不变。
  scope.loadInitialPrompts = loadInitialPrompts;

  // 函数体已搬到 src/bridge-save-initial-prompts.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveInitialPromptsImpl = null;
  // saveInitialPrompts 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数



  /**
   * 保存/删除一份初始提示词。空内容 = 删除。
   * 写入失败时把内存改动回滚，保证「接口说失败」与「内存里确实没变」一致。
   * @returns {{ok: boolean, statusCode?: number, error?: string, key?: string, deleted?: boolean, chars?: number, entry?: object|null}}
   */
  // 函数体已搬到 src/bridge-set-initial-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.setInitialPromptImpl = null;
  // setInitialPrompt 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 首次唤醒时插入的环境段；没有配置就返回空串（不影响原有 prompt）。
   * 超长内容按上限截断后注入（文件可能被手工改过），并在截断处留省略号。
   */
  // 函数体已搬到 src/bridge-format-initial-prompt-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let formatInitialPromptV2Impl = null;
  function formatInitialPromptV2(...args) {
    if (!formatInitialPromptV2Impl) formatInitialPromptV2Impl = createFormatInitialPromptV2({ getInitialPrompt: getInitialPrompt, truncateText: truncateText, initialPromptMaxChars: scope.initialPromptMaxChars });
    return formatInitialPromptV2Impl(...args);
  }
  scope.formatInitialPromptV2 = formatInitialPromptV2;

  // 函数体已搬到 src/bridge-format-participation-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.formatParticipationV2Impl = null;
  // formatParticipationV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-suggest-quiet-ms-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.suggestQuietMsV2Impl = null;
  // suggestQuietMsV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 2026-11-08：24 小时没再被提起的话题不再进提示词、也不再在唤醒时被续命。
  // 01:45 WIP 实测 9 条 6 天前的话题 strength 仍是 1.0，每轮 01:32 被
  // reinforceOnWake 续命，「明早八点」这类过期约定一直注入 → 模型翻旧账。
  // 没有时间戳的老数据保守保留（不误伤），只挡明确过期的话题。
  scope.MEMORY_TOPIC_FRESH_MS = 24 * 60 * 60 * 1000;


  // 约定/承诺/待兑现的事，比闲聊更该记住（2026-11-29 重要性调节）。
  const TOPIC_AGENDA_RE = /(明天|明早|明晚|后天|今晚|八点|约定|约好|答应|记得|别忘|必须|分工|说好|待会|回头)/;

  /** 话题重要性：只改变忘得快慢，不影响是否注入。AI 可以显式给 extra.importance。 */
  function topicImportance(text, extra) {
    const given = Number(extra?.importance);
    if (Number.isFinite(given)) return Math.max(0.6, Math.min(1.8, given));
    return TOPIC_AGENDA_RE.test(String(text || '')) ? 1.3 : 1;
  }

    // B-2 记忆域惰性装配：首次调用时 main() 的依赖已全部初始化（避开 TDZ）。
  const memoryAffect = createMemoryAffect({ cfg: scope.cfg, log: log });
  ({ formatMemoryV2: scope.formatMemoryV2 } = createMemoryFormat({
    MEMORY_TOPIC_FRESH_MS: scope.MEMORY_TOPIC_FRESH_MS,
    memoryAffect,
  }));
  let __memoryDomain = null;
  function getMemoryDomain() {
    if (!__memoryDomain) __memoryDomain = createMemoryDomain({
      affectOf: (st) => (st?.key ? memoryAffect.tag(scope.emotionStore.get(scope.emotionKeyOf(st.key), resolveEmotionConfig(scope.cfg))) : null), cfg: scope.cfg, clearPendingWakeDrainV2: clearPendingWakeDrainV2, compactModelMessage: compactModelMessage, decayTopics: decayTopics, describeAge: describeAge, getSocialV2State: scope.getSocialV2State, inferTopicExpiry: inferTopicExpiry, isPrivateKey: isPrivateKey, isSystemNotice: isSystemNotice, isTimerWakeReason: scope.isTimerWakeReason, localClockText: localClockText, log: log, looksLikeDrafting: looksLikeDrafting, lookupMemberUid: lookupMemberUid, memoryStrength: memoryStrength, pendingWakeStats: scope.pendingWakeStats, pendingWakeTtlMsV2: scope.pendingWakeTtlMsV2, privateBatchWindowMs: scope.privateBatchWindowMs, readThroughSeqV2: readThroughSeqV2, redactKnownTokensOnly: scope.redactKnownTokensOnly, reinforceMemory: reinforceMemory, resolveForgetConfig: resolveForgetConfig, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, scheduleWakeV2: scope.scheduleWakeV2, selfDisplayName: scope.selfDisplayName, setupSleepTimerV2: scope.setupSleepTimerV2, topicImportance, topicLabel: topicLabel, topicSimilarity: topicSimilarity, truncateText: truncateText, turnDeliveredSeqs: scope.turnDeliveredSeqs, v2ToolEnabled: scope.v2ToolEnabled, wakePriorityV2: scope.wakePriorityV2,
    });
    return __memoryDomain;
  }
  scope.getMemoryDomain = getMemoryDomain;

  // appendMemoryV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  loadSocialV2State();
  // 开机即把令牌刷进两份指令文件（房间 + QQ 聊天工作区），否则要等第一次保存状态才写。
  try { scope.syncRoomTokenFile(true); } catch (error) { log('启动时同步会话令牌失败:', error?.message ?? error); }
  // 操作者预写的会话初始提示词（与控制台入口同样在 main() 里；损坏时只读降级，不阻塞启动）。
  loadInitialPrompts();

  function isSocialEnabled() {
    return scope.currentMode === 'reserved' && scope.cfg.social?.enabled !== false;
  }
  scope.isSocialEnabled = isSocialEnabled;

  function socialState(key) {
    if (!scope.social.states.has(key)) {
      scope.social.states.set(key, { phase: 'idle', lastCheckAt: 0, nextCheckAt: 0, lastActiveMessageAt: 0, activeEnteredAt: 0, activeDeadlineAt: 0, activeExitAt: 0, lastAiReplyAt: 0, lastFollowUpAt: 0, probeDeadline: 0, proactiveNextCheckAt: 0, lastProactiveAt: 0, proactiveUnanswered: 0, proactiveAwaitingSince: 0 });
    }
    return scope.social.states.get(key);
  }
  scope.socialState = socialState;

  // 启动阶段的"明确与 AI 有关"：@ / 提到名字 / 必回关键词 / 管理员私聊
  // 函数体已搬到 src/bridge-is-direct-address.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let isDirectAddressImpl = null;
  function isDirectAddress(...args) {
    if (!isDirectAddressImpl) isDirectAddressImpl = createIsDirectAddress({ isDirectedAtAi: isDirectedAtAi, selfNickname: scope.selfNickname, cfg: scope.cfg });
    return isDirectAddressImpl(...args);
  }
  scope.isDirectAddress = isDirectAddress;


  // 活跃期批量检测用的"必须回"判断：不依赖 event，只认昵称/关键词/直接针对 AI 的提问
  // 函数体已搬到 src/bridge-is-must-reply-text.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let isMustReplyTextImpl = null;
  function isMustReplyText(...args) {
    if (!isMustReplyTextImpl) isMustReplyTextImpl = createIsMustReplyText({ isDirectedAtAi: isDirectedAtAi, selfNickname: scope.selfNickname, cfg: scope.cfg });
    return isMustReplyTextImpl(...args);
  }

  /**
   * 关系侧入站记账（2026-11-26）：语义判定影子 + 多轴五轴账本。
   *
   * 为什么要抽成共用函数：一代路径在 appendRecentMessage 里记账，
   * 二代仿真（reserved2，线上跑的）在这之前就 return 了——
   * 记账只挂在一代路径上＝影子/五轴/阶梯在生产上永远不执行。
   * 现在两条分支都调这同一个入口，谁都不会漏。
   */
  // 函数体已搬到 src/bridge-record-relationship-signals.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordRelationshipSignalsImpl = null;
  function recordRelationshipSignals(...args) {
    if (!recordRelationshipSignalsImpl) recordRelationshipSignalsImpl = createRecordRelationshipSignals({ classifyMessage: classifyMessage, log: log, social: scope.social, affinityShadow: scope.affinityShadow, axesStore: scope.axesStore, axisSelfEval: scope.axisSelfEval });
    return recordRelationshipSignalsImpl(...args);
  }
  scope.recordRelationshipSignals = recordRelationshipSignals;
  // 函数体已搬到 src/bridge-append-recent-message.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.appendRecentMessageImpl = null;
  // appendRecentMessage 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-append-summary.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let appendSummaryImpl = null;
  function appendSummary(...args) {
    if (!appendSummaryImpl) appendSummaryImpl = createAppendSummary({ truncateText: truncateText, social: scope.social });
    return appendSummaryImpl(...args);
  }
  scope.appendSummary = appendSummary;

  /**
   * 对话记录里的**说话人标签**（2026-11-21 人称消歧根修）。
   *
   * 以前自己的消息标成「你：」。这条标签位于**冒号左边**，是"谁在说"的标签；
   * 但角色卡通篇是第二人称写的（「你是小吉」），上下文里「你」天然被读成
   * **对方**。于是同一段提示里出现两个互相打架的「你」：标签的「你」指自己、
   * 正文的「你」指对方，模型只能猜 —— 这就是她经常把话说串的原因之一。
   * 更糟的是 sender 字段在「我」「小吉」之间混用（同一条存两份），也一样不可靠。
   *
   * 改用**身份词**：身份词表达的是"是谁"，不会被第二人称叙述污染。
   * 这与 qq-model-view.js 里 `who` 字段用「我方/对方」的既有约定一致。
   *   自己 → 【我方】      别人 → 【对方】      主人手动打的 → 【管理员】
   * 前缀用方括号围住，和「【群聊上下文】」等既有标记同形，不会被当成正文。
   *
   * 角色语义对齐（2026-12-10 对标 SillyTavern / Agnaistic）：将来若走 messages
   * 结构可直接映射 —— 【我方】≈ assistant（模型自己），【对方·X】≈ user（别人），
   * 【管理员·对方】≈ system（主人代打）。当前主通道把历史压进单条 user 文本，
   * 原生 role 由 DSH 会话管，桥接层只做文本对齐，不拆 role 数组。
   */


  /**
   * 同文出处标注跑在 src/social/context-provenance.js 里（2026-12-24 抽出成纯函数，可单测）。
   * 这里只负责拼 label 与媒体提示，去重指针由 annotateSameText 统一加。
   */
  function buildContextBlock(key) {
    const ctx = (scope.social.recentMessages.get(key) ?? []).slice(-Number(scope.cfg.social?.contextWindow ?? 15));
    const items = ctx.map((m) => {
      // 媒体提示并进 text 再比同文：带图的「哈哈」和纯文字的「哈哈」不是同一条，
      // 不该被挂成同文指针（2026-12-24 审查建议，行内只算一次 hint）。
      const text = `${m.text}${scope.mediaHintFor(key, m.messageId, m.media)}`;
      // 视角渲染（2026-12-24 老大批了「做」）：自己的话不进 user 位，别人的话才进。
      // 协议层拆不出 assistant 位（session/prompt 的 content 只有 text/image，无 role），
      // 所以只做能做到的那一半：她自己说过的话不再贴回来（她本来就在自己的发送记录里），
      // 免得同一句话两份表示、各自带不同前缀 —— 那正是她把自己读成别人的土壤。
      return { text, line: `${speakerLabelOf(m)}：${text}`, self: !m.isOwner && isMineMessage(m) };
    });
    const picked = scope.cfg.social?.contextView?.hideSelf === false ? items : withoutSelfLines(items);
    return annotateSameText(picked).join('\n') || '（无）';
  }
  scope.buildContextBlock = buildContextBlock;

  /**
   * 按"有没有多个说话人"给出人称提示的强度。
   * 一对一私聊只给一行；出现第三个声音（群聊、有人插话）才展开完整对照表。
   * 单一实现，避免各处提示措辞漂移（历史上提示词重复加上下文，会把规则稀释掉）。
   */


  // 触发进入活跃（启动阶段 → 活跃阶段）
  // 函数体已搬到 src/bridge-enter-active.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.enterActiveImpl = null;
  // enterActive 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // cancelSocialTimers 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // cancelAllSocialTimers 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 离开仿真模式时清理全部社交运行时状态，避免旧定时器/状态残留。
  // 函数体已搬到 src/bridge-cleanup-social-for-mode-change.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.cleanupSocialForModeChangeImpl = null;
  // cleanupSocialForModeChange 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // leaveActive 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 活跃阶段：只贴"没给过 AI 的新消息"（上下文在会话历史里，不重复贴，不贴人格）
  // allowSilent=false 表示这条必须回（被 @/点名/私聊等），不提供 [SILENT] 出口。
  // 函数体已搬到 src/bridge-build-batch-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildBatchPromptImpl = null;
  function buildBatchPrompt(...args) {
    if (!buildBatchPromptImpl) buildBatchPromptImpl = createBuildBatchPrompt({ speakerLabelOf: speakerLabelOf, pronounHintFor: pronounHintFor, mediaHintFor: scope.mediaHintFor , DIRECTION_HINT: scope.DIRECTION_HINT, MULTI_MSG_HINT: scope.MULTI_MSG_HINT, SILENT_MARKER: scope.SILENT_MARKER});
    return buildBatchPromptImpl(...args);
  }

  // 冷场试探：让 AI 基于会话自然说一句（只给状态背景，不注入"试探"意图）
  function buildProbePrompt(key) {
    const ctx = scope.buildContextBlock(key);
    return `【群聊上下文】\n${ctx}\n\n${pronounHintFor(ctx)}群里安静了一会儿，你可以说点什么。如果不想说，请只输出 ${scope.SILENT_MARKER}。\n${scope.MULTI_MSG_HINT}`;
  }

  // 活跃超时退场：让 AI 自然地说一句收尾/潜水话，说完后安静下来。
  // 只给“该收尾了”的暗示，不暴露桥接的计时机制。
  // 活视图：给 bridge-stage-02b.js 用的 main 作用域
  let runStage02bView = null;
  const getRunStage02bView = () => {
    if (!runStage02bView) {
      runStage02bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
    buildBatchPrompt, buildProbePrompt, flushPendingTopics, isMustReplyText,
    get pendingTopics() { return pendingTopics; }, set pendingTopics(v) { pendingTopics = v; }, tryFollowUp,
      }));
    }
    return runStage02bView;
  };
  if (await stageNS02b.runStage02b({ scope: getRunStage02bView() })) return;
function drainPendingWakeV2(...args) {
    if (!scope.drainPendingWakeV2Impl) scope.drainPendingWakeV2Impl = createDrainPendingWakeV2({ log: log, getSocialV2State: scope.getSocialV2State, oldestPendingWakeAtV2: scope.oldestPendingWakeAtV2, pendingWakeMaxWaitMs: scope.pendingWakeMaxWaitMs, armPendingWakeDrainV2: scope.armPendingWakeDrainV2, hasRealInflightV2: scope.hasRealInflightV2, dropPendingWakeKey: scope.dropPendingWakeKey, disarmPendingWakeLease: scope.disarmPendingWakeLease, replayPendingWakeReasonsV2: scope.replayPendingWakeReasonsV2, pendingWakeStats: scope.pendingWakeStats });
    return scope.drainPendingWakeV2Impl(...args);
  }
  scope.drainPendingWakeV2 = drainPendingWakeV2;

  return false;
}
