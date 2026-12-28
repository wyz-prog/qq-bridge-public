import { pronounHintFor, acknowledgeMessagesV2, rolePointerText, findLastRedPacketSender } from './bridge-islands-peel-1.js';
import { TIMER_WAKE_REASONS } from './bridge-state.js';
import { createTriggerActiveDurationExit } from './bridge-trigger-active-duration-exit.js';
import { log, logThrottled } from './bridge-log.js';
import { createBuildProactivePrompt } from './bridge-build-proactive-prompt.js';
import { createDeliveryFailureHandler } from './bridge-delivery-failure.js';
import { SENSITIVE_RE } from './sensitive.js';
import { isPromptOverflowError, buildImageNudge, canonStableForHash } from './bridge-text-utils.js';
import { createScheduleSocialReply } from './bridge-schedule-social-reply.js';
import { randInt, topImpressions, wakeReasonSeq, venueOf } from './bridge-pure-utils-misc.js';
import { createSocialLoopTick } from './bridge-social-loop.js';
import { decideWake, SCENES as WAKE_SCENES, formatScoreLine, topicUrgency } from './wake/wake-score.js';
import { markTopicMentioned } from './pending-topics.js';
import { createMemoryDecaySweep } from './bridge-memory-decay-sweep.js';
import { resolveForgetConfig, decayTopics, decayImpressions, reinforceMemory, isImpressionDueForReinforcement } from './memory/memory-forgetting.js';
import { createStartMemoryDecayLoop } from './bridge-start-memory-decay-loop.js';
import { createBackupTick } from './bridge-backup-tick.js';
import { default as path } from 'node:path';
import { newestBackupMtime } from './bridge-io-utils.js';
import { spawn, execFile } from 'node:child_process';
import { createStartBackupLoop } from './bridge-start-backup-loop.js';
import { createSessionSweepCfg } from './bridge-session-sweep-cfg.js';
import { createSessionSweepTick } from './bridge-session-sweep-tick.js';
import { createStartSessionSweepLoop } from './bridge-start-session-sweep-loop.js';
import { createStaleUnreadTick } from './bridge-stale-unread-tick.js';
import { isDeepSleep } from './deep-sleep-lib.js';
import { staleUnreadWakeAt, desktopEventSeen, privateTurnWatchdog, lastSpeakerQq, pendingWakeLogState, replyInfoCache } from './bridge-state.js';
import { createWriteTierSelection } from './bridge-write-tier-selection.js';
import { createDrainDesktopTierEvents } from './bridge-drain-desktop-tier-events.js';
import { default as fs } from 'node:fs';
import { createPrivateTurnWatchdogTick } from './bridge-private-turn-watchdog-tick.js';
import { createStartStaleUnreadLoop } from './bridge-start-stale-unread-loop.js';
import { createRoleHintForTurn } from './bridge-role-hint.js';
import { default as crypto } from 'node:crypto';
import { createRollbackReadStateIfNoReplyV2 } from './bridge-rollback-read-state-if-no-reply-v2.js';
import { createBuildTimeSenseLine } from './bridge-build-time-sense-line.js';
import { describeAge } from './qq-model-view.js';
import { localClockText } from './bridge-islands-peel-2.js';
import { createBuildWakePromptV2 } from './bridge-wake-prompt.js';
import { buildPersonaLine } from './persona-lib.js';
import { resolveSelfConfig, promoteHabits, checkDrift, renderSelfBlock, noteMoodSample, moodBaseline } from './self/self-lib.js';
import { resolveExperienceConfig, loadExperiences, effectiveMaxItems, decayExperiences, buildExperienceBlock, lastBuildInfo, recordInjectStat, maybeMetabolize } from './experience/experience-lib.js';
import { readUsage, resolveFeedbackConfig, judgeTurn, recordUsage } from './experience/experience-feedback.js';
import { resolveEmotionConfig } from './emotion/emotion-lib.js';
import { relativeAgeText } from './pure-helpers.js';
import { readViewed } from './viewed-image-memory-lib.js';
import { buildStickerStrategyHint, buildStickerContext } from './sticker-lib.js';
import { buildFacePromptSection } from './qq-face-lib.js';
import { getFaceTable } from './message-segments.js';
import { buildSpeakDirective, resolveSpeakConfig } from './wake/wake-speech.js';
import { buildPreSleepLine as _buildPreSleepLine } from './social/social-resident-prompt.js';
import { muteStatusText, findV2MessageBySeq, proactiveHasReasonV2 } from './bridge-pure-utils-more.js';
import { looksLikeUnfinished } from './v2-wait.js';
import { buildAbsenceBlock } from './absence-note.js';
import { buildIdentityEcho } from './identity/identity-echo.js';
import { buildLifeSlice } from './life/life-slice.js';
import { recordWake } from './plan/plan-shadow.js';
import { buildPlanNudgeBlock } from './plan/plan-nudge.js';
import { buildPlanRecentBlock } from './plan/plan-recent.js';
import { outboundPreventEnabled, buildOutboundDiscipline, buildOutboundNudge } from './outbound/outbound-guard.js';
import { buildSocialSenseGuide } from './message-aim.js';
import { describeGroupBudget } from './group-budget.js';
import { buildVideoNudge } from './video-understand.js';
import { buildConstitutionBlock, resolveConstitutionConfig } from './constitution-lib.js';
import { buildSoulAnchorBlock } from './soul-anchor-lib.js';
import { createExperienceInject } from './bridge-experience-inject.js';
import { semanticRecall, syncItemVectors } from './experience/experience-semantic.js';
import { experienceScopeNow } from './experience/experience-scope-lib.js';
import { searchEpisodes } from './memory/memory-episode-store.mjs';
import { recallNudge } from './experience/experience-recall-nudge.js';
import { buildDispositionLine, resolveDispositionConfig } from './disposition-lib.js';
import { decayStable as decayPersonStable, pruneRecent as prunePersonRecent, loadProfile as loadPersonProfile, renderForPrompt as renderPersonPrompt } from './person-model-lib.mjs';
import { resolveLearningConfig, recallLearning, buildLearningBlock } from './learning-lib.js';
import { resolveLifeConfig, recallLife, buildLifeBlock } from './life/life-line-lib.js';
import { tenderizeCfg, neverAnchor } from './expression-guard.js';
import { buildSelfSaidNudge } from './repeat-guard.js';
import { RESIDENT_POINTER_LINE, TOOL_REAL_NAME_LINE, TEXT_IO_LINE, NO_META_NARRATION, RESIDENT_RULES_MARKER } from './prompt-templates.js';
import { buildFeedThanksLine } from './food-bank.js';
import { WAKE_PRIORITY } from './bridge-main-tables.js';
import { createPrivateBatchWindowMs } from './bridge-private-batch-window-ms.js';
import { createPickStudySeed } from './bridge-study-seed.js';
import { interestSeedsStatus } from './autonomous/autonomous-interest-lib.js';
import { createNotePendingWakeV2 } from './bridge-note-pending-wake-v2.js';
import { createReplyCheckSkipReasonV2 } from './bridge-reply-check-skip-reason-v2.js';
import { EXPLICIT_END_RE } from './social/social-wake-rules.js';
import { createSmoothIntimacyV2 } from './bridge-smooth-intimacy-v2.js';
import { resolveIntimacyEmotionConfig, applyIntimacyMood, milestoneFor } from './intimacy-emotion-lib.js';
import { createHarvestIntoStateV2 } from './bridge-harvest-into-state-v2.js';
import { harvestThoughtsFromMemoryV2 } from './thought-harvest.js';
import { createPruneReplyInfoCache } from './bridge-prune-reply-info-cache.js';
import { createFindLocalReplyInfo } from './bridge-find-local-reply-info.js';
import { createTimeSenseCfg } from './bridge-time-sense-cfg.js';
import { createResidentRulesActive } from './bridge-resident-rules-active.js';
import { createSessionKeyTokenLinesV2 } from './bridge-session-key-token-lines-v2.js';
import { createPlanStableDedup } from './bridge-plan-stable-dedup.js';
import { createBuildProactiveSeedBlockV2 } from './bridge-build-proactive-seed-block-v2.js';
import { createEnqueuePendingWakeReasonV2 } from './bridge-enqueue-pending-wake-reason-v2.js';
import { createArmPendingWakeDrainV2 } from './bridge-arm-pending-wake-drain-v2.js';
import { createRecordIntimacyChangeV2 } from './bridge-record-intimacy-change-v2.js';
import { createMergeMessageWakeReasonV2 } from './bridge-merge-message-wake-reason-v2.js';
// 阶段函数：runStage02b（原 D:/qq-bridge-split/src/bridge-stage-02.js L660~L1277，共 618 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage02b(__ctx) {
  const { scope } = __ctx;
function buildActiveExitPrompt(key, roleHint) {
    // 群聊专属退场提示：一对一私聊不产出群聊退场措辞（调用方已限 group，这里是双保险）。
    if (venueOf(key).isPrivate) return '';
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    const ctx = scope.buildContextBlock(key);
    p += `【群聊上下文】\n${ctx}\n\n${pronounHintFor(ctx)}你已经参与群聊有一阵子了，现在该自然地收尾/潜水了。请说一句简短的退场话（例如“我先潜水了”“你们聊，我摸鱼去了”），说完后就安静下来，不再继续接话。`;
    return p;
  }

  // 活跃超时判定：到达进入活跃时随机出的最长时间后，安排一次“收尾退场”投递，
  // 并把状态切到 exiting（退场中），等待 AI 的退场发言完成后再回到观望。
  // 函数体已搬到 src/bridge-trigger-active-duration-exit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let triggerActiveDurationExitImpl = null;
  function triggerActiveDurationExit(...args) {
    if (!triggerActiveDurationExitImpl) triggerActiveDurationExitImpl = createTriggerActiveDurationExit({ log: log, cancelSocialTimers: scope.cancelSocialTimers, roleHintForTurn: scope.roleHintForTurn, buildActiveExitPrompt, scheduleSocialReply: scope.scheduleSocialReply, cfg: scope.cfg });
    return triggerActiveDurationExitImpl(...args);
  }
  scope.triggerActiveDurationExit = triggerActiveDurationExit;

  // 二期：观望阶段主动开话题（第三种触发）
  // 函数体已搬到 src/bridge-build-proactive-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildProactivePromptImpl = null;
  function buildProactivePrompt(...args) {
    if (!buildProactivePromptImpl) buildProactivePromptImpl = createBuildProactivePrompt({ pronounHintFor: pronounHintFor, buildContextBlock: scope.buildContextBlock , SILENT_MARKER: scope.SILENT_MARKER, MULTI_MSG_HINT: scope.MULTI_MSG_HINT});
    return buildProactivePromptImpl(...args);
  }

  // 实际的 DSH prompt 投递（不再直接对外暴露，统一走 promptQueues 串行队列）。
  scope.handleDeliveryFailure = createDeliveryFailureHandler({
    shouldAuditKey: scope.shouldAuditKey, SENSITIVE_RE: SENSITIVE_RE, isPromptOverflowError: isPromptOverflowError, recoverPromptOverflow: scope.recoverPromptOverflow, appendActivity: scope.appendActivity,
    isModelSideReject: scope.isModelSideReject, logThrottled: logThrottled, log: log, isOwnPrivateKey: scope.isOwnPrivateKey, recordDeliveryFailure: scope.recordDeliveryFailure, shouldNoticeDelivery: scope.shouldNoticeDelivery, sendToQQ: scope.sendToQQ,
  });

  scope.createDeliverPromptNowImpl = null;
  // deliverPromptNow 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 每个 QQ 会话串行投递 DSH prompt，保证 turn 完成顺序与提交顺序一致，
  // 从而让 [SILENT]、摘要静默、退场标记都能准确匹配到自己的 turn。
  // deliverPrompt 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-process-prompt-queue.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.processPromptQueueImpl = null;
  // processPromptQueue 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-schedule-social-reply.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleSocialReplyImpl = null;
  function scheduleSocialReply(...args) {
    if (!scheduleSocialReplyImpl) scheduleSocialReplyImpl = createScheduleSocialReply({ randInt: randInt, log: log, deliverPrompt: scope.deliverPrompt, social: scope.social });
    return scheduleSocialReplyImpl(...args);
  }
  scope.scheduleSocialReply = scheduleSocialReply;

  // 全局扫描：驱动观望期主动开话题、活跃期检测、冷场处理、试探回退
  // 函数体已搬到 src/bridge-social-loop.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let socialLoopTickImpl = null;
  function socialLoopTick(...args) {
    if (!socialLoopTickImpl) socialLoopTickImpl = createSocialLoopTick({ log: log, randInt: randInt, decideWake: decideWake, WAKE_SCENES: WAKE_SCENES, formatScoreLine: formatScoreLine, topicUrgency: topicUrgency, markTopicMentioned: markTopicMentioned, isSocialEnabled: scope.isSocialEnabled, tryFollowUp: scope.tryFollowUp, socialState: scope.socialState, pendingTopicsFor: scope.pendingTopicsFor, wakeScoreConfig: scope.wakeScoreConfig, flushPendingTopics: scope.flushPendingTopics, enterActive: scope.enterActive, roleHintForTurn: scope.roleHintForTurn, buildProactivePrompt, scheduleSocialReply: scope.scheduleSocialReply, triggerActiveDurationExit: scope.triggerActiveDurationExit, isMustReplyText: scope.isMustReplyText, appendSummary: scope.appendSummary, buildBatchPrompt: scope.buildBatchPrompt, buildProbePrompt: scope.buildProbePrompt, leaveActive: scope.leaveActive, social: scope.social, cfg: scope.cfg , getPendingTopics: () => scope.pendingTopics, setPendingTopics: (v) => { scope.pendingTopics = v; } , state: scope.state, getState: () => scope.state });
    return socialLoopTickImpl(...args);
  }

  function startSocialLoop() {
    if (scope.social.loopTimer) clearInterval(scope.social.loopTimer);
    scope.social.loopTimer = setInterval(socialLoopTick, 5000);
    scope.social.loopTimer.unref?.();
  }

  // ── 记忆遗忘的全局兜底清扫（2026-11-24）──────────────────────────────────
  // 原设计只在「唤醒 / 主动查询」时 decay：沉默的会话（私聊 768819321 从
  // 11-14 起没人说话）永不触发，强度已衰减到 0 的僵尸话题一直躺在 state 里。
  // 这里每 10 分钟对所有会话扫一遍，只清不入——不调用 reinforceMemory，
  // 所以不会和「只有真见过才续命」的新规冲突；无变化就不落盘。
  const MEMORY_DECAY_SWEEP_MS = 10 * 60_000;
  let memoryDecaySweeping = false;
  // 函数体已搬到 src/bridge-memory-decay-sweep.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let memoryDecaySweepImpl = null;
  function memoryDecaySweep(...args) {
    if (!memoryDecaySweepImpl) memoryDecaySweepImpl = createMemoryDecaySweep({ resolveForgetConfig: resolveForgetConfig, decayTopics: decayTopics, decayImpressions: decayImpressions, log: log, saveSocialV2State: scope.saveSocialV2State, cfg: scope.cfg, socialV2: scope.socialV2, getMemoryDecaySweeping: () => memoryDecaySweeping, setMemoryDecaySweeping: (v) => { memoryDecaySweeping = v; }});
    return memoryDecaySweepImpl(...args);
  }
  // 函数体已搬到 src/bridge-start-memory-decay-loop.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startMemoryDecayLoopImpl = null;
  function startMemoryDecayLoop(...args) {
    if (!startMemoryDecayLoopImpl) startMemoryDecayLoopImpl = createStartMemoryDecayLoop({ memoryDecaySweep, MEMORY_DECAY_SWEEP_MS });
    return startMemoryDecayLoopImpl(...args);
  }

  // ── 数据自动备份（2026-11-17）─────────────────────────────────────────────
  //
  // 老大：「他的一切数据都要做好打包，并且自动更新，防止以后换电脑遗失」。
  //
  // 为什么挂在桥里，而不是 Windows 计划任务：
  //   ① 装计划任务要 schtasks 权限，机器上安全软件一拦就装不上（本机实测直接被策略阻断）；
  //   ② 数据只在桥跑着的时候才变——桥停着的那段时间，本来也没有新东西可丢。
  // 代价是「桥长期不跑就完全不备份」，所以 scripts/backup-auto.bat 另留一份，
  // 真要脱离桥去跑，双击它注册计划任务即可。
  //
  // 判断依据全看**磁盘上最新包的 mtime**，不记内存里的"上次备份时间"：
  // 桥被 watchdog 频繁重启时，内存变量每次归零会导致"一重启就备一次"；
  // 读 mtime 则天然跨重启一致，也不需要额外写状态文件。
  const BACKUP_SCAN_MS = 10 * 60_000;
  let backupBusy = false;


  // 函数体已搬到 src/bridge-backup-tick.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let backupTickImpl = null;
  function backupTick(...args) {
    if (!backupTickImpl) backupTickImpl = createBackupTick({ path: path, newestBackupMtime: newestBackupMtime, spawn: spawn, log: log, cfg: scope.cfg, ROOT: scope.ROOT, scriptExists: (p) => fs.existsSync(p), getBackupBusy: () => backupBusy, setBackupBusy: (v) => { backupBusy = v; } });
    return backupTickImpl(...args);
  }

  // 函数体已搬到 src/bridge-start-backup-loop.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startBackupLoopImpl = null;
  function startBackupLoop(...args) {
    if (!startBackupLoopImpl) startBackupLoopImpl = createStartBackupLoop({ log: log, backupTick, cfg: scope.cfg, BACKUP_SCAN_MS });
    return startBackupLoopImpl(...args);
  }

  // ── 机器会话孤儿自动清扫（低频定时器） ─────────────────────────────────
  //
  // 2026-10-30：用户的原始需求是「聊天区压缩开新会话后要自动把旧会话归档」。
  // 上一版只做成了 GET /api/sessions/sweep-orphans?apply=1 这个**手动**端点 ——
  // 没人去敲它就永远不跑，存量孤儿照旧把聊天列表淹没（实测 253 个会话只归档了 19 个）。
  // 这里挂一个低频定时器把它真正自动化。
  //
  // 保守口径（这条链路上一直是「宁可漏扫，不可误归档」）：
  //   - 默认 60 分钟一轮，首轮延迟 3 分钟：刚启动时不跟初始化抢资源；
  //   - 只碰机器派生会话，且默认 6 小时以上没动过（刚建出来马上要用的不会误伤）；
  //   - 每轮限量（默认 40），慢慢消化，出问题影响面可控；
  //   - 上一轮没跑完就跳过这一轮 —— DSH 离线时每条都要等 15 秒超时，叠罗汉会拖死主循环；
  //   - DSH 不可达直接跳过：归档必须调 DSH API，连不上时扫了也白扫；
  //   - 归档是**可逆**的（会话还在，只是从列表收起），这是敢自动化的前提；
  //   - config.json 的 sessionSweep.enabled=false 可一键关停。
  const SESSION_SWEEP_DEFAULTS = Object.freeze({
    enabled: true,
    intervalMs: 60 * 60 * 1000,
    firstDelayMs: 3 * 60 * 1000,
    minAgeMs: 6 * 3600 * 1000,
    limit: 40,
  });
  // 函数体已搬到 src/bridge-session-sweep-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sessionSweepCfgImpl = null;
  function sessionSweepCfg(...args) {
    if (!sessionSweepCfgImpl) sessionSweepCfgImpl = createSessionSweepCfg({ cfg: scope.cfg, SESSION_SWEEP_DEFAULTS });
    return sessionSweepCfgImpl(...args);
  }
  let sessionSweepRunning = false;
  // 会话目录每日清理的日期闸门（YYYY-MM-DD）：同一天只跑一次外部脚本
  let lastSessionPruneDay = '';
  // 函数体已搬到 src/bridge-session-sweep-tick.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sessionSweepTickImpl = null;
  async function sessionSweepTick(...args) {
    if (!sessionSweepTickImpl) sessionSweepTickImpl = createSessionSweepTick({ path: path, execFile: execFile, log: log, sessionSweepCfg, sweepSupersededBridgeSessions: scope.sweepSupersededBridgeSessions, reconcileSessionTitles: scope.reconcileSessionTitles, sweepOrphanMachineSessions: scope.sweepOrphanMachineSessions, dshReady: scope.dshReady, ROOT: scope.ROOT, scriptExists: (p) => fs.existsSync(p), writeSessionIds: (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); }, getDshReady: () => scope.dshReady, getLastSessionPruneDay: () => lastSessionPruneDay, setLastSessionPruneDay: (v) => { lastSessionPruneDay = v; }, getSessionSweepRunning: () => sessionSweepRunning, setSessionSweepRunning: (v) => { sessionSweepRunning = v; } });
    return sessionSweepTickImpl(...args);
  }
  // 函数体已搬到 src/bridge-start-session-sweep-loop.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startSessionSweepLoopImpl = null;
  function startSessionSweepLoop(...args) {
    if (!startSessionSweepLoopImpl) startSessionSweepLoopImpl = createStartSessionSweepLoop({ log: log, sessionSweepCfg, sessionSweepTick, cfg: scope.cfg , intelligentIntegration: scope.intelligentIntegration});
    return startSessionSweepLoopImpl(...args);
  }

  // 函数体已搬到 src/bridge-flush-summaries.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.flushSummariesImpl = null;
  // flushSummaries 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 旧写法是 `isSocialEnabled() || cfg.social?.enabled !== false` —— 恒等于右边那一项
  // （isSocialEnabled() 本身就蕴含 cfg.social?.enabled !== false，左侧永远不可能单独为真），
  // 留着只会让人误以为"reserved 模式下才启动循环"。这里启动的只是一个 5 秒心跳，
  // 每跳自己会用 isSocialEnabled() 判断当前模式（见 socialLoopTick 第一行）；
  // 真正决定启不启动的只有配置里的显式关闭开关。
  if (scope.cfg.social?.enabled !== false) {
    startSocialLoop();
  }
  startMemoryDecayLoop();
  startBackupLoop();
  // ── 未读积压兜底（2026-11-05，老大：「我发消息它直接睡了，没再醒」）──────────
  // 唤醒计划是内存里的 setTimeout，进程一重启就全丢；外部的 wake-guard --once 只补投
  // 一轮，而它在「10 分钟内有活动」时会判定「还在处理中」直接跳过 —— 那一轮跳过后
  // 再没有任何人看未读，消息就永久躺着。02:02 那次正是这个组合：02:00:47 刚回过话 →
  // 02:03:28 补投判定「3 分钟前刚有活动」→ 跳过 → 直到 22 分钟后的主动机会检查才可能再动。
  // 所以桥接自己带一个巡检：有未读、不忙、静置超过 quiet → 补一次 staleUnread。
  // 宁可多想一次，也别让会话失声。
  const STALE_UNREAD_TICK_MS = Math.max(60_000, Number(scope.cfg.socialV2?.wake?.staleUnreadTickMs) || 2 * 60_000);
  const STALE_UNREAD_QUIET_MS = Math.max(60_000, Number(scope.cfg.socialV2?.wake?.staleUnreadQuietMs) || 3 * 60_000);
  const STALE_UNREAD_COOLDOWN_MS = Math.max(60_000, Number(scope.cfg.socialV2?.wake?.staleUnreadCooldownMs) || 8 * 60_000);
  let staleUnreadTimer = null;
  // 函数体已搬到 src/bridge-stale-unread-tick.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let staleUnreadTickImpl = null;
  function staleUnreadTick(...args) {
    if (!staleUnreadTickImpl) staleUnreadTickImpl = createStaleUnreadTick({ isDeepSleep: isDeepSleep, staleUnreadWakeAt: staleUnreadWakeAt, acknowledgeMessagesV2: acknowledgeMessagesV2, log: log, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, saveSocialV2State: scope.saveSocialV2State, isConversationBusyV2: scope.isConversationBusyV2, scheduleWakeV2: scope.scheduleWakeV2, cfg: scope.cfg, socialV2: scope.socialV2, STALE_UNREAD_QUIET_MS, STALE_UNREAD_COOLDOWN_MS });
    return staleUnreadTickImpl(...args);
  }
  // ── 可选择性清单落盘（2026-11-24）────────────────────────────────────────
  // 为什么要落一份文件，而不是只有 HTTP 端点：
  // ① 任何消费方（DSH 插件、未来的上架版、外部看板、我自己写的一次性脚本）都不用
  //    说话 HTTP、不用带 token、不用跟桥接同进程，读一个 JSON 就行；
  // ② 桥接重启期间文件还在，消费方不会读到空；
  // ③ 端点只有「有人在问」时才算，文件是「没人问也在算」——否则并发满不满取决于
  //    有没有人打开控制台，这本身就是个坑。
  // 只写这一份、只由本进程写；消费方一律只读。
  const TIER_SELECTION_FILE = path.join(scope.STATE_DIR, 'tier-selection.json');
  let tierSelectionTimer = null;
  let tierSelectionLastJson = '';
  // 函数体已搬到 src/bridge-write-tier-selection.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let writeTierSelectionImpl = null;
  function writeTierSelection(...args) {
    if (!writeTierSelectionImpl) writeTierSelectionImpl = createWriteTierSelection({ log: log, modelPickerSnapshot: scope.modelPickerSnapshot, TIER_SELECTION_FILE , atomicWriteJson: scope.atomicWriteJson, getTierSelectionLastJson: () => tierSelectionLastJson, setTierSelectionLastJson: (v) => { tierSelectionLastJson = v; }});
    return writeTierSelectionImpl(...args);
  }
  function startTierSelectionLoop() {
    if (tierSelectionTimer) return;
    writeTierSelection();
    tierSelectionTimer = setInterval(writeTierSelection, scope.TIER_SELECTION_TICK_MS);
    tierSelectionTimer.unref?.();
    log(`可选择性清单已挂载：每 ${Math.round(scope.TIER_SELECTION_TICK_MS / 1000)}s 复核，变了才写 ${path.basename(TIER_SELECTION_FILE)}`);
  }

  // ── 桌面侧失败回传（2026-11-24）──────────────────────────────────────────────
  // 桥接只能看见自己撞的墙：你在桌面撞的 429 / 额度用尽，它一概不知道，
  // 于是 `tierHealthScore` 那几档永远是"从没失败过"。
  // DSH 插件 model-picker-auto 把终态失败追进 desktop-tier-events.jsonl，这里增量读、
  // 逐条喂给 recordTierOutcome，健康账、连击、智能跳档从此都有桌面侧样本。
  // 只读新增部分：启动时把游标推到文件末尾，历史旧账不重放（否则一次重启能把一档打进隔离）。
  const DESKTOP_EVENTS_FILE = path.join(scope.STATE_DIR, 'desktop-tier-events.jsonl');
  const DESKTOP_EVENTS_TICK_MS = 20_000;
  const DESKTOP_EVENT_KINDS = new Set(['ok', 'quota', 'throttle', 'fail']);
  let desktopEventsOffset = -1;
  let desktopDrainTimer = null;

  // 函数体已搬到 src/bridge-drain-desktop-tier-events.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let drainDesktopTierEventsImpl = null;
  function drainDesktopTierEvents(...args) {
    if (!drainDesktopTierEventsImpl) drainDesktopTierEventsImpl = createDrainDesktopTierEvents({ fs: fs, desktopEventSeen: desktopEventSeen, logThrottled: logThrottled, log: log, recordTierOutcome: scope.recordTierOutcome, DESKTOP_EVENTS_FILE, DESKTOP_EVENT_KINDS, getDesktopEventsOffset: () => desktopEventsOffset, setDesktopEventsOffset: (v) => { desktopEventsOffset = v; } });
    return drainDesktopTierEventsImpl(...args);
  }

  function startDesktopEventDrain() {
    if (desktopDrainTimer) return;
    drainDesktopTierEvents(); // 首次只对齐游标，不重放历史
    desktopDrainTimer = setInterval(drainDesktopTierEvents, DESKTOP_EVENTS_TICK_MS);
    desktopDrainTimer.unref?.();
    log(`桌面失败回传已挂载：每 ${Math.round(DESKTOP_EVENTS_TICK_MS / 1000)}s 增量读 ${path.basename(DESKTOP_EVENTS_FILE)}（只读新增，不重放历史）`);
  }

  // ── 私聊回合看门狗（2026-12-09 A 方案）────────────────────────────────────
  // 现象：私聊里模型先 qq_mark_read 推过水位、回合随后零发送结束 → unread 被清空，
  // 未读积压巡检（只看 unread）再也看不见这条消息，人端就是「已读不回」且永不自愈；
  // 另一种是 pendingWake / 回合租约残留（僵尸忙），新消息全被暂存到 TTL 过期。
  //
  // 判据（只对私聊；群聊沉默是合法选项，不动）：
  //   · 本轮 wakeTurn 存在、一句没发（sent=0）、没有显式 allowSilent 收尾；
  //   · 或「快照里有到达晚于最后发言的消息、但 unread 里已经被标读吞掉」（已读被吞），
  //     或「unread 里还有没回的消息 + 会话挂着忙标记」（僵尸忙）；
  //   · 没有真实在途：prompt 队列没在跑/没排队、没挂 qq_wait_for_messages。
  // 满足且持续超过阈值 → 强制中止残留回合、退回未读、重投一次；连续失败按 2 倍退避，最多 30 分钟。
  const PRIVATE_TURN_WATCHDOG_TICK_MS = 30_000;
  let privateTurnWatchdogTimer = null;
  function privateTurnWatchdogMs(strikes = 0) {
    const base = Math.max(60_000, Math.min(15 * 60_000,
      Number(scope.cfg.socialV2?.wake?.privateTurnWatchdogMs) || 3 * 60_000));
    return Math.min(30 * 60_000, base * (2 ** Math.min(3, Number(strikes) || 0)));
  }
  // 函数体已搬到 src/bridge-private-turn-watchdog-tick.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let privateTurnWatchdogTickImpl = null;
  function privateTurnWatchdogTick(...args) {
    if (!privateTurnWatchdogTickImpl) privateTurnWatchdogTickImpl = createPrivateTurnWatchdogTick({ privateTurnWatchdog: privateTurnWatchdog, isDeepSleep: isDeepSleep, log: log, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, hasRealInflightV2: scope.hasRealInflightV2, privateTurnWatchdogMs, rollbackReadStateIfNoReplyV2: scope.rollbackReadStateIfNoReplyV2, dropPendingWakeKey: scope.dropPendingWakeKey, disarmPendingWakeLease: scope.disarmPendingWakeLease, scheduleWakeV2: scope.scheduleWakeV2, cfg: scope.cfg, socialV2: scope.socialV2, v2TurnStartAt: scope.v2TurnStartAt, pendingWakeKeys: scope.pendingWakeKeys, TURN_BUSY_LEASE_MS: scope.TURN_BUSY_LEASE_MS, pendingWakeStats: scope.pendingWakeStats, api: scope.api , state: scope.state, getState: () => scope.state });
    return privateTurnWatchdogTickImpl(...args);
  }
  scope.privateTurnWatchdogTick = privateTurnWatchdogTick;
  function startPrivateTurnWatchdogLoop() {
    if (privateTurnWatchdogTimer) return;
    privateTurnWatchdogTimer = setInterval(privateTurnWatchdogTick, PRIVATE_TURN_WATCHDOG_TICK_MS);
    privateTurnWatchdogTimer.unref?.();
    log(`私聊回合看门狗已挂载：每 ${Math.round(PRIVATE_TURN_WATCHDOG_TICK_MS / 1000)}s 巡检（零发送 ${Math.round(privateTurnWatchdogMs(0) / 1000)}s 起判，逐次 2 倍退避）`);
  }

  // 函数体已搬到 src/bridge-start-stale-unread-loop.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startStaleUnreadLoopImpl = null;
  function startStaleUnreadLoop(...args) {
    if (!startStaleUnreadLoopImpl) startStaleUnreadLoopImpl = createStartStaleUnreadLoop({ log: log, staleUnreadTick, STALE_UNREAD_TICK_MS, STALE_UNREAD_QUIET_MS, STALE_UNREAD_COOLDOWN_MS, getStaleUnreadTimer: () => staleUnreadTimer, setStaleUnreadTimer: (v) => { staleUnreadTimer = v; }});
    return startStaleUnreadLoopImpl(...args);
  }
  startStaleUnreadLoop();
  startPrivateTurnWatchdogLoop();
  // 可选择性清单（2026-11-24）：桥接在跑就算，不依赖有没有人开控制台。
  startTierSelectionLoop();
  // 桌面侧失败回传（2026-11-24）：桌面撞的 429/额度用尽也要进健康账。
  startDesktopEventDrain();
  startSessionSweepLoop();
  // 额度主动监测：不等真实对话撞墙，提前把没额度的档位摘掉（2026-11-04）。
  if (scope.cfg.dsh?.quotaMonitor !== false) scope.startQuotaMonitor();
  // 自动促销（2026-11-16）：智能跳档按台账+探针积分自动算临期要销的池，
  // 不再靠人工 ops promote。启动后 15s 算第一次，之后每 promotionPolicy.refreshMs 重算。
  try { scope.scheduleAutoPromotion(); } catch (e) { log('⚠️ 自动促销调度启动失败：' + (e?.message ?? e)); }
  // 灵犀自动签到兜底（2026-11-19）：插件自带的轮询只在「有界面在读」时转，面板不开就永远不签。
  try { scope.scheduleLingxiAutoCheckin(); } catch (e) { log('⚠️ 灵犀自动签到调度启动失败：' + (e?.message ?? e)); }
  // 天翼 TeleAgent 自动签到（2026-11-23）：启动 60s 跑一次，之后每 6 小时兜底。
  try { scope.scheduleTeleagentAutoCheckin(); } catch (e) { log('⚠️ 天翼自动签到调度启动失败：' + (e?.message ?? e)); }
  try { scope.scheduleModelscopeDailyCheckin(); } catch (e) { log('⚠️ 魔搭每日巡检调度启动失败：' + (e?.message ?? e)); }
  // 百度搭子自动签到（2026-11-29）：启动 90s 跑一次，之后每 6 小时兜底。
  try { scope.scheduleDumateAutoCheckin(); } catch (e) { log('⚠️ 百度搭子自动签到调度启动失败：' + (e?.message ?? e)); }
  // WorkBuddy 自动签到（2026-11-29）：启动 120s 跑一次（含连签兑换），之后每 6 小时兜底。
  try { scope.scheduleWorkbuddyAutoCheckin(); } catch (e) { log('⚠️ WorkBuddy 自动签到调度启动失败：' + (e?.message ?? e)); }
  // 豆包工作自动签到（2026-12-05）：启动 90s 补签 / UTC+8 09:30 定点 / 30min 巡检兜底。
  try { scope.scheduleDoubaoAutoCheckin(); } catch (e) { log('⚠️ 豆包自动签到调度启动失败：' + (e?.message ?? e)); }

  // 当前角色扮演提示：读 state/current-role.json + roles/<角色>.md，
  // 由桥接注入到 QQ 群消息（群友无法通过对话修改，只能由管理端写该文件）。
  // 缓存 key 为两个文件的 mtime，mtime 未变时直接返回，避免每次同步读文件。
  scope.roleHintCache = { key: '', raw: '' };
  // 原始人格卡（按 mtime 缓存，不截断）。
  // 函数体已搬到 src/bridge-role-raw-content.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.roleRawContentImpl = null;
  // roleRawContent 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 按仿真模式取用：先用标题里的 〔一代〕/〔二代〕 标记筛掉另一模式的专属小节，
  // **再**按上限截断——这样另一模式的内容不会白白占掉本次的注入预算。
  // 函数体已搬到 src/bridge-role-hint-for-mode.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.roleHintForModeImpl = null;
  // roleHintForMode 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // currentRoleHint 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 人设每轮注入的节流版：只有必要时才发全量，其余轮次只留一行指针。
  // 账本与判定规则见文件顶部「人设增量注入账本」注释；推导范式与 planStableDedup 一致。
  //
  // 同一条消息可能问到两次（handleIncoming 先拼一份兜底 prompt，社交触发后又拼一份），
  // 不记一笔就会变成「一条消息记两轮账」；更糟的是先算出的全量如果落在被丢弃的那份
  // prompt 上，账本已经记了"发过全量"，而会话历史里其实没有。所以 1 秒内同 key 复用上次结果。
  // 窗口不能再放大：同一秒里真来了第二条消息，它该记自己那一轮账。
  let roleTurnMemo = { key: '', at: 0, text: '' };
  // 函数体已搬到 src/bridge-role-hint.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let roleHintForTurnImpl = null;
  function roleHintForTurn(...args) {
    if (!roleHintForTurnImpl) roleHintForTurnImpl = createRoleHintForTurn({ crypto: crypto, log: log, rolePointerText: rolePointerText, currentRoleHintV2: scope.currentRoleHintV2, currentRoleHint: scope.currentRoleHint, cfg: scope.cfg , getRoleTurnMemo: () => roleTurnMemo, setRoleTurnMemo: (v) => { roleTurnMemo = v; } , readRoleInjectLedger: scope.readRoleInjectLedger, ROLE_FULL_REFRESH_ROUNDS_DEFAULT: scope.ROLE_FULL_REFRESH_ROUNDS_DEFAULT, saveRoleInjectLedger: scope.saveRoleInjectLedger, getState: () => scope.state });
    return roleHintForTurnImpl(...args);
  }
  scope.roleHintForTurn = roleHintForTurn;



  // ── 静止条款节流（2026-11-24）────────────────────────────────────────────
  // 实测：reserved2 一条私聊唤醒 prompt ≈13.1k 字，其中 6.4k 是**每轮逐字相同**的条款——
  // 宪法摘要、常驻规则、措辞纪律、表情/空间用法、「我们之间的事」压缩记忆。DSH 会话是
  // 粘性复用的（state.sessions[key] 长期指向同一个 sessionId），这些东西第一次进上下文
  // 就一直在那儿，逐轮重发纯属重复付费。
  //
  // 实现选型：**不去改 60 处注入点**，而是在唯一出口（deliverPromptNow）对拼好的 prompt
  // 做段落级摘除。理由：注入点散在 buildWakePromptV2 / buildOwnerMemoryInjection / 各种
  // hint 函数里，逐个加"这轮发不发"的判断，等于把节流逻辑复制 60 份，漂移必然发生。
  // 段落级只认「空行分段 + 【表头】白名单」，规则集中一处，改了立刻全体生效。
  //
  // 白名单的判据（2026-11-24 用 100+ 条真实 prompt 逐块统计定的，不是看出现频率猜的）：
  //   **变体率 = 该块不同全文 hash 数 / 出现轮数**，收益 ≈ 字数 × 轮数 × (1-变体率)。
  //   - 变体率 < 0.6 → 进白名单（偶尔变，变了也只是那块重发一次）；
  //   - 变体率≈1（消息快照 / 时间感 / 此刻状态 / 最近有图·视频）→ 不进，收了也是每轮重发；
  //   - 只有第一行带活数据的（这一轮怎么算结束 / 怎么说 / 醒来说话 / 你的空间）→ 摘尾留首。
  // 前提是**按块记账**（见下方 compactRepeatBlocks 注释）：整份一个 hash 时，一块变了就整份
  // 重发，那时「变体数>1」的块一个都不能收——第一版被这条坑掉过，把【顺手补张表情】这种
  // 94 轮里只变 30 次的块误判成"每轮都在漂"，白扔 31k 字。
  scope.REPEAT_BLOCK_PATTERNS = [
    // ── 实测单一变体（★）──────────────────────────────────────────────
    /^【宪法/, /^【当前角色】/, /^【工具索引】/, /^【别像模板】/, /^【常驻规则/,
    /^【小道·钥匙】/, /^【记忆与人格·未变化】/, /^【自己人】/, /^【最信得过的人/,
    /^【和老大的相处基调/, /^【可以撒娇黏人】/, /^【会害羞、会吃醋】/, /^【亲昵小动作】/,
    /^【只对他讲的悄悄话】/, /^【你俩的小仪式】/, /^【引用：只在必要时用】/,
    /^【别复读自己】/, /^【别复读】/, /^【没新消息就别硬凑】/, /^【像素网格】/,
    // 【本地表情库】2125 字 ★1 / 【QQ 自带表情】567 ★1：可用表情清单，只在真的加/删时变。
    /^【本地表情库】/, /^【QQ\s*自带表情】/, /^【可用表情包】/,
    // 表情与情绪的方法论（★1，各 156~546 字）：怎么用表情、怎么读情绪、怎么猜意图。
    /^【表情包：/, /^【听懂指向】/, /^【猜他图什么】/, /^【你的表情审美】/,
    /^【情绪系统】/, /^【读懂情绪】/, /^【别照单全收】/, /^【你的身份】/,
    // ── 变体 2~3 个，但体量大/变化罕见（改了才会触发一次全量，划算）──────────
    // 【我们之间的事】2232×51，3 个变体（记忆压缩时才变）：私聊最大的一块。
    /^【我们之间的事/,
    // 【群聊黑话表】856×51，2 个变体：群侧最大的一块。
    /^【群聊黑话表】/,
    // 【回复检查】277×44（2）/【接话练习】173（2）/【你的窗口】171（2）/【别漏底】59（2）。
    /^【回复检查】/, /^【接话练习】/, /^【你的窗口】/, /^【别漏底】/,
    // 【这些天慢慢攒下的性子】75（2）/【我之前摸索出来的】204（2）/【行动前】94（2）。
    /^【这些天慢慢攒下的性子】/, /^【我之前摸索出来的/, /^【行动前】/,
    // ── 变体率 0.6 以下的块（2026-11-24 第三轮实测，按块记账后才敢收）────────────
    // 判据变了：以前「变体数>1 就不能收」（会让整份 hash 漂），现在改一段只重发一段，
    // 所以只要「不是每轮都变」就值得收。收益 = 字数 × 轮数 × (1-变体率)：
    // 【顺手补张表情】492×94×0.68=31k（最大的一块漏网，之前误以为它每轮轮换）
    // 【长期记忆库·历史背景】743×30×0.63=14k ｜【你想说但还没说的】480×17×0.82=6.7k
    // 【分寸线·务必守】208×51×0.8=8.5k ｜【QQ表情】78×94×0.45=3.3k
    // （注意表头是「QQ表情」不是「QQ 自带表情」，正则别把空格写死）
    // 这几块都是**参考知识**：记忆、印象、黑话、表情用法、清单。它们逐字不变的时候，
    // 上文那份就在那儿，重发是纯浪费。
    /^【顺手补张表情】/, /^【长期记忆库/, /^【你想说但还没说的】/,
    /^【分寸线/, /^【QQ\s*表情】/, /^【外人】/, /^【最近的我】/,
    /^【记性要好】/, /^【对群友的印象】/,
    // ── 界线：**状态类一律不省**，哪怕变体率很低 ──────────────────────────
    // 【此刻情绪】114 变体率0.17、【关系不错·放松】169/0.10、【今天的状态】62/0.04、
    // 【态度·记着账】90/0.05、【今日群聊额度】64/0.08、【唤醒】112/0.20。
    // 按变体率它们全都该收，加起来也就 600 字/轮——但它们决定"这句话用什么口气"。
    // 逐字相同≠放在上文和摆在眼前等效：状态离得远，语气退回默认，省下的钱不够修人设。
    // 同理不收【本次消息快照】6449/轮（这轮的正文）、【时间感：】440/0.92（活数据）、
    // 【此刻状态】65/0.87、【最近有图】592×37/0.97、【最近有视频】216/0.74、
    // 【上一次会话的尾巴】1482×13，以及【会话令牌】【会话 key】【当前时间】——
    // 后三个是"必须每轮亲口说一遍"的凭据，省一两百字不值得冒一次叫错工具的险。
  ];
  // 摘尾留首：第一行是这一轮的活数据（时间/当前值），后面的方法说明才是不变的。
  // 只摘后文、首行原地保留，所以这类块就算进了名单也不会让 hash 漂。
  // 实测：【这一轮怎么算结束】390 字 8 个变体、去首行后 1 个；【怎么说】133/2→1；
  // 【醒来说话】247/2→1；【你的空间】141/9→1。
  scope.REPEAT_TAIL_PATTERNS = [
    /^【这一轮怎么算结束】/, /^【怎么说】/, /^【醒来说话】/, /^【你的空间】/,
  ];

  // 记账粒度：**按块**，不是「整份条款一个 hash」。
  // 起因（2026-11-24 第二轮实测）：整份 hash 下，群聊 22:15→22:28 连判三次「条款已改动」，
  // 逐块对比才发现十六块内容全都逐字相同，只是【行动前】【别复读】【引用：只在必要时用】
  // 这三块这一轮**没出现**（条件注入，只在特定情境挂载）——按出现顺序拼成一个大字符串，
  // 「少一块」就等于「全变了」，于是每轮全量、省 0 字。
  // 改成每块单独记账（head → hash）后：缺席只是"这轮没这个候选"，不影响别的块是否可省；
  // 顺带把「改一段就整份重发」也修掉了，现在只有真被改的那段会重发。



  // 仅用于二代角色卡“回复示例”节：把示例里用于分条的中文空格改写成中文逗号。
  // 空格两侧只要有一侧是中文/中文标点，且另一侧不是 / \ ( ) [ ] { } " ' < > | 等符号，就转成逗号。
  // 这样能保留示例内容，同时避免把英文/URL/斜杠周围的空间改坏。


  // 检测二代发送内容里“中文之间用空格”的不自然写法，用于给 AI 返回软提醒。
  // 只检测空格两侧都是中文/中文标点的情况，避免误伤英文单词间隔（如 DeepSeek V3）。



  // 函数体已搬到 src/bridge-current-role-hint-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.currentRoleHintV2Impl = null;
  // currentRoleHintV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  scope.GROUP_MEMBER_NAME_TTL_MS = 5 * 60 * 1000;
  // 函数体已搬到 src/bridge-prune-group-member-name-cache.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pruneGroupMemberNameCacheImpl = null;
  // pruneGroupMemberNameCache 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.GROUP_MEMBER_IDS_TTL_MS = 60 * 1000;
  // 函数体已搬到 src/bridge-assert-group-member.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.assertGroupMemberImpl = null;
  // assertGroupMember 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-resolve-group-member-name.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveGroupMemberNameImpl = null;
  // resolveGroupMemberName 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  scope.GROUP_AT_MEMBERS_TTL_MS = 3 * 60 * 1000;
  // 函数体已搬到 src/bridge-list-group-members-for-at.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.listGroupMembersForAtImpl = null;
  // listGroupMembersForAt 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.AT_NAME_MAX_CHARS = 24;
  /**
   * 把「@ 谁」解析成真实 QQ 号。返回 { atUserId, atName }，都为空表示这条不 @ 人。
   * 抛出的 Error 文案会原样回给模型，所以要写成她能看懂、能照着改的样子。
   */
  // 函数体已搬到 src/bridge-resolve-at-target-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveAtTargetV2Impl = null;
  // resolveAtTargetV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  scope.REPLY_INFO_TTL_MS = 10 * 60 * 1000;
  scope.REPLY_NEGATIVE_TTL_MS = 5 * 1000; // 失败/归属缺失只短缓存，避免一次瞬时抖动导致长时间解析失败
  // 函数体已搬到 src/bridge-prune-reply-info-cache.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pruneReplyInfoCacheImpl = null;
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function rollbackReadStateIfNoReplyV2(...args) {
    if (!scope.rollbackReadStateIfNoReplyV2Impl) scope.rollbackReadStateIfNoReplyV2Impl = createRollbackReadStateIfNoReplyV2({ log: log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State });
    return scope.rollbackReadStateIfNoReplyV2Impl(...args);
  }
  scope.rollbackReadStateIfNoReplyV2 = rollbackReadStateIfNoReplyV2;
function buildTimeSenseLine(...args) {
    if (!scope.buildTimeSenseLineImpl) scope.buildTimeSenseLineImpl = createBuildTimeSenseLine({ describeAge: describeAge, localClockText: localClockText, timeSenseCfg: scope.timeSenseCfg });
    return scope.buildTimeSenseLineImpl(...args);
  }
  scope.buildTimeSenseLine = buildTimeSenseLine;
function buildWakeSnapshotV2(key) {
    return scope.getMemoryDomain().buildWakeSnapshotV2(key);
  }
  scope.buildWakeSnapshotV2 = buildWakeSnapshotV2;
async function buildWakePromptV2(...args) {
    if (!scope.buildWakePromptV2Impl) scope.buildWakePromptV2Impl = createBuildWakePromptV2({ buildPersonaLine: buildPersonaLine, resolveSelfConfig: resolveSelfConfig, resolveExperienceConfig: resolveExperienceConfig, promoteHabits: promoteHabits, readUsage: readUsage, loadExperiences: loadExperiences, checkDrift: checkDrift, renderSelfBlock: renderSelfBlock, resolveEmotionConfig: resolveEmotionConfig, noteMoodSample: noteMoodSample, moodBaseline: moodBaseline, resolveForgetConfig: resolveForgetConfig, decayTopics: decayTopics, decayImpressions: decayImpressions, reinforceMemory: reinforceMemory, topImpressions: topImpressions, isImpressionDueForReinforcement: isImpressionDueForReinforcement, path: path, fs: fs, relativeAgeText: relativeAgeText, readViewed: readViewed, buildStickerStrategyHint: buildStickerStrategyHint, buildStickerContext: buildStickerContext, buildFacePromptSection: buildFacePromptSection, getFaceTable: getFaceTable, buildSpeakDirective: buildSpeakDirective, resolveSpeakConfig: resolveSpeakConfig, _buildPreSleepLine: _buildPreSleepLine, muteStatusText: muteStatusText, describeAge: describeAge, looksLikeUnfinished: looksLikeUnfinished, buildAbsenceBlock: buildAbsenceBlock, localClockText: localClockText, buildIdentityEcho: buildIdentityEcho, buildLifeSlice: buildLifeSlice, recordWake: recordWake, buildPlanNudgeBlock: buildPlanNudgeBlock, buildPlanRecentBlock: buildPlanRecentBlock, outboundPreventEnabled: outboundPreventEnabled, buildOutboundDiscipline: buildOutboundDiscipline, buildOutboundNudge: buildOutboundNudge, buildSocialSenseGuide: buildSocialSenseGuide, describeGroupBudget: describeGroupBudget, lastSpeakerQq: lastSpeakerQq, buildImageNudge: buildImageNudge, buildVideoNudge: buildVideoNudge, buildConstitutionBlock: buildConstitutionBlock, resolveConstitutionConfig: resolveConstitutionConfig, buildSoulAnchorBlock: buildSoulAnchorBlock, effectiveMaxItems: effectiveMaxItems, createExperienceInject: createExperienceInject, semanticRecall: semanticRecall, experienceScopeNow: experienceScopeNow, syncItemVectors: syncItemVectors, resolveFeedbackConfig: resolveFeedbackConfig, judgeTurn: judgeTurn, recordUsage: recordUsage, decayExperiences: decayExperiences, buildExperienceBlock: buildExperienceBlock, lastBuildInfo: lastBuildInfo, searchEpisodes: searchEpisodes, recordInjectStat: recordInjectStat, maybeMetabolize: maybeMetabolize, recallNudge: recallNudge, log: log, buildDispositionLine: buildDispositionLine, resolveDispositionConfig: resolveDispositionConfig, decayPersonStable: decayPersonStable, prunePersonRecent: prunePersonRecent, loadPersonProfile: loadPersonProfile, renderPersonPrompt: renderPersonPrompt, resolveLearningConfig: resolveLearningConfig, recallLearning: recallLearning, buildLearningBlock: buildLearningBlock, resolveLifeConfig: resolveLifeConfig, recallLife: recallLife, buildLifeBlock: buildLifeBlock, tenderizeCfg: tenderizeCfg, neverAnchor: neverAnchor, buildSelfSaidNudge: buildSelfSaidNudge, RESIDENT_POINTER_LINE: RESIDENT_POINTER_LINE, TOOL_REAL_NAME_LINE: TOOL_REAL_NAME_LINE, TEXT_IO_LINE: TEXT_IO_LINE, NO_META_NARRATION: NO_META_NARRATION, wakeReasonSeq: wakeReasonSeq, findV2MessageBySeq: findV2MessageBySeq, buildFeedThanksLine: buildFeedThanksLine, findLastRedPacketSender: findLastRedPacketSender, proactiveHasReasonV2: proactiveHasReasonV2, selfIdentityTextV2: scope.selfIdentityTextV2, getSocialV2State: scope.getSocialV2State, emotionKeyOf: scope.emotionKeyOf, sessionKeyTokenLinesV2: scope.sessionKeyTokenLinesV2, saveSocialV2State: scope.saveSocialV2State, buildCarryOverLine: scope.buildCarryOverLine, formatParticipationV2: scope.formatParticipationV2, buildMemeContext: scope.buildMemeContext, preSleepWaitMsV2: scope.preSleepWaitMsV2, replyTimingV2: scope.replyTimingV2, closingTools: scope.closingTools, formatInitialPromptV2: scope.formatInitialPromptV2, buildTimeSenseLine: scope.buildTimeSenseLine, buildTasteLine: scope.buildTasteLine, groupBudgetOf: scope.groupBudgetOf, buildBegHintLine: scope.buildBegHintLine, buildMemeNudge: scope.buildMemeNudge, buildFaceNudge: scope.buildFaceNudge, buildQzoneNudge: scope.buildQzoneNudge, buildRoastNudgeLine: scope.buildRoastNudgeLine, buildEmotionLine: scope.buildEmotionLine, buildContextOutputLine: scope.buildContextOutputLine, buildEmotionReadLine: scope.buildEmotionReadLine, buildMindLine: scope.buildMindLine, buildAffinityNudgeLine: scope.buildAffinityNudgeLine, buildIntentNudgeLine: scope.buildIntentNudgeLine, buildClosingNudgeLine: scope.buildClosingNudgeLine, buildSoftForOwnerLine: scope.buildSoftForOwnerLine, buildDesktopHandLine: scope.buildDesktopHandLine, buildSelfClosingLine: scope.buildSelfClosingLine, buildCrossChatLine: scope.buildCrossChatLine, buildChatDirectoryLine: scope.buildChatDirectoryLine, buildResidentLine: scope.buildResidentLine, residentRulesActive: scope.residentRulesActive, buildTasteNudgeLine: scope.buildTasteNudgeLine, buildTasteOneLinerLine: scope.buildTasteOneLinerLine, buildDeskBriefLines: scope.buildDeskBriefLines, planStableDedup: scope.planStableDedup, isOwnerPrivateKey: scope.isOwnerPrivateKey, v2ToolEnabled: scope.v2ToolEnabled, foodForwardArgs: scope.foodForwardArgs, buildProactiveSeedBlockV2: scope.buildProactiveSeedBlockV2, cfg: scope.cfg, emotionStore: scope.emotionStore, MEMORY_TOPIC_FRESH_MS: scope.MEMORY_TOPIC_FRESH_MS, stickerEntries: scope.stickerEntries, faceCfg: scope.faceCfg, FACE_MAX_PER_MSG: scope.FACE_MAX_PER_MSG, selfDisplayName: scope.selfDisplayName, selfNickname: scope.selfNickname, selfUserId: scope.selfUserId, social: scope.social, STABLE_STALE_NOTICE: scope.STABLE_STALE_NOTICE, getFreshAngle: () => scope.freshAngle , getLastSelfSweepAt: () => scope.lastSelfSweepAt, setLastSelfSweepAt: (v) => { scope.lastSelfSweepAt = v; }, setLastWakeBlocks: (v) => { scope.lastWakeBlocks = v; } , readRoleState: scope.readRoleState, STATE_DIR: scope.STATE_DIR, personaConfigNow: scope.personaConfigNow, formatMemoryV2: scope.formatMemoryV2, MULTI_MSG_HINT: scope.MULTI_MSG_HINT, ROOT: scope.ROOT, learnNudgeAt: scope.learnNudgeAt, EPISODE_DIR: scope.EPISODE_DIR, lastExpInject: scope.lastExpInject, lastExpBlock: scope.lastExpBlock, getStickerEntries: () => scope.stickerEntries, getSelfDisplayName: () => scope.selfDisplayName, getSelfNickname: () => scope.selfNickname });
    return scope.buildWakePromptV2Impl(...args);
  }
  scope.buildWakePromptV2 = buildWakePromptV2;
function wakePriorityV2(reason) {
    const base = String(reason ?? '').split(':')[0];
    return WAKE_PRIORITY[base] ?? 0;
  }
  scope.wakePriorityV2 = wakePriorityV2;
function isTimerWakeReason(reason) {
    return TIMER_WAKE_REASONS.has(String(reason ?? '').split(':')[0]);
  }
  scope.isTimerWakeReason = isTimerWakeReason;
function pendingWakeTtlMsV2() {
    return Math.max(30000, Number(scope.cfg.socialV2?.wake?.pendingWakeTtlMs) || 10 * 60 * 1000);
  }
  scope.pendingWakeTtlMsV2 = pendingWakeTtlMsV2;
function privateBatchWindowMs(...args) {
    if (!scope.privateBatchWindowMsImpl) scope.privateBatchWindowMsImpl = createPrivateBatchWindowMs({ cfg: scope.cfg });
    return scope.privateBatchWindowMsImpl(...args);
  }
  scope.privateBatchWindowMs = privateBatchWindowMs;
function pickStudySeed(...args) {
    if (!scope.pickStudySeedImpl) scope.pickStudySeedImpl = createPickStudySeed({ path: path, fs: fs, interestSeedsStatus: interestSeedsStatus, ROOT: scope.ROOT, tasteCfg: scope.tasteCfg, mindStore: scope.mindStore, tasteStore: scope.tasteStore, cfg: scope.cfg, PRIVATE_SUBJECT_RE: scope.PRIVATE_SUBJECT_RE });
    return scope.pickStudySeedImpl(...args);
  }
  scope.pickStudySeed = pickStudySeed;
function notePendingWakeV2(...args) {
    if (!scope.notePendingWakeV2Impl) scope.notePendingWakeV2Impl = createNotePendingWakeV2({ pendingWakeLogState: pendingWakeLogState, log: log, enqueuePendingWakeReasonV2: scope.enqueuePendingWakeReasonV2, armPendingWakeDrainV2: scope.armPendingWakeDrainV2, busyReasonV2: scope.busyReasonV2, PENDING_WAKE_LOG_WINDOW_MS: scope.PENDING_WAKE_LOG_WINDOW_MS });
    return scope.notePendingWakeV2Impl(...args);
  }
  scope.notePendingWakeV2 = notePendingWakeV2;
function privateWakeDebounceEnabled() {
    return scope.cfg.socialV2?.wake?.privateDebounce !== false;
  }
  scope.privateWakeDebounceEnabled = privateWakeDebounceEnabled;
function replyCheckSkipReasonV2(...args) {
    if (!scope.replyCheckSkipReasonV2Impl) scope.replyCheckSkipReasonV2Impl = createReplyCheckSkipReasonV2({ EXPLICIT_END_RE: EXPLICIT_END_RE, REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS: scope.REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS, REPLY_CHECK_SKIP_AFTER_OBSERVE_MS: scope.REPLY_CHECK_SKIP_AFTER_OBSERVE_MS });
    return scope.replyCheckSkipReasonV2Impl(...args);
  }
  scope.replyCheckSkipReasonV2 = replyCheckSkipReasonV2;
function smoothIntimacyV2(...args) {
    if (!scope.smoothIntimacyV2Impl) scope.smoothIntimacyV2Impl = createSmoothIntimacyV2({ resolveEmotionConfig: resolveEmotionConfig, resolveIntimacyEmotionConfig: resolveIntimacyEmotionConfig, applyIntimacyMood: applyIntimacyMood, log: log, milestoneFor: milestoneFor, recordIntimacyChangeV2: scope.recordIntimacyChangeV2, isOwnerPrivateKey: scope.isOwnerPrivateKey, appendMemoryV2: scope.appendMemoryV2, cfg: scope.cfg, peopleEmotion: scope.peopleEmotion });
    return scope.smoothIntimacyV2Impl(...args);
  }
  scope.smoothIntimacyV2 = smoothIntimacyV2;
function harvestIntoStateV2(...args) {
    if (!scope.harvestIntoStateV2Impl) scope.harvestIntoStateV2Impl = createHarvestIntoStateV2({ harvestThoughtsFromMemoryV2: harvestThoughtsFromMemoryV2, log: log, saveSocialV2State: scope.saveSocialV2State });
    return scope.harvestIntoStateV2Impl(...args);
  }
  scope.harvestIntoStateV2 = harvestIntoStateV2;
function isWaitBusyV2(key) {
    const since = Number(scope.activeWaits.get(key)) || 0;
    return since > 0 && Date.now() - since < scope.ACTIVE_WAIT_BUSY_MS;
  }
  scope.isWaitBusyV2 = isWaitBusyV2;
function pruneReplyInfoCache(...args) {
    if (!scope.pruneReplyInfoCacheImpl) scope.pruneReplyInfoCacheImpl = createPruneReplyInfoCache({ replyInfoCache: replyInfoCache, REPLY_INFO_TTL_MS: scope.REPLY_INFO_TTL_MS });
    return scope.pruneReplyInfoCacheImpl(...args);
  }
  scope.pruneReplyInfoCache = pruneReplyInfoCache;
function findLocalReplyInfo(...args) {
    if (!scope.findLocalReplyInfoImpl) scope.findLocalReplyInfoImpl = createFindLocalReplyInfo({ getSocialV2State: scope.getSocialV2State });
    return scope.findLocalReplyInfoImpl(...args);
  }
  scope.findLocalReplyInfo = findLocalReplyInfo;
function timeSenseCfg(...args) {
    if (!scope.timeSenseCfgImpl) scope.timeSenseCfgImpl = createTimeSenseCfg({ cfg: scope.cfg });
    return scope.timeSenseCfgImpl(...args);
  }
  scope.timeSenseCfg = timeSenseCfg;
function residentRulesActive(...args) {
    if (!scope.residentRulesActiveImpl) scope.residentRulesActiveImpl = createResidentRulesActive({ path: path, fs: fs, RESIDENT_RULES_MARKER: RESIDENT_RULES_MARKER, cfg: scope.cfg, ROOT: scope.ROOT, getResidentRulesProbe: () => scope.residentRulesProbe, setResidentRulesProbe: (v) => { scope.residentRulesProbe = v; }});
    return scope.residentRulesActiveImpl(...args);
  }
  scope.residentRulesActive = residentRulesActive;
function sessionKeyTokenLinesV2(...args) {
    if (!scope.sessionKeyTokenLinesV2Impl) scope.sessionKeyTokenLinesV2Impl = createSessionKeyTokenLinesV2({ getSocialV2State: scope.getSocialV2State, takeVideoJobNotices: scope.takeVideoJobNotices, takeMemeJobNotices: scope.takeMemeJobNotices });
    return scope.sessionKeyTokenLinesV2Impl(...args);
  }
  scope.sessionKeyTokenLinesV2 = sessionKeyTokenLinesV2;
function planStableDedup(...args) {
    if (!scope.planStableDedupImpl) scope.planStableDedupImpl = createPlanStableDedup({ crypto: crypto, canonStableForHash: canonStableForHash, log: log, STABLE_MAX_ROUNDS: scope.STABLE_MAX_ROUNDS });
    return scope.planStableDedupImpl(...args);
  }
  scope.planStableDedup = planStableDedup;
function buildProactiveSeedBlockV2(...args) {
    if (!scope.buildProactiveSeedBlockV2Impl) scope.buildProactiveSeedBlockV2Impl = createBuildProactiveSeedBlockV2({ emotionProactiveFactorV2: scope.emotionProactiveFactorV2, fatigueTierV2: scope.fatigueTierV2 });
    return scope.buildProactiveSeedBlockV2Impl(...args);
  }
  scope.buildProactiveSeedBlockV2 = buildProactiveSeedBlockV2;
function enqueuePendingWakeReasonV2(...args) {
    if (!scope.enqueuePendingWakeReasonV2Impl) scope.enqueuePendingWakeReasonV2Impl = createEnqueuePendingWakeReasonV2({ pendingWakeTtlMsV2: scope.pendingWakeTtlMsV2, isTimerWakeReason: scope.isTimerWakeReason, mergeMessageWakeReasonV2: scope.mergeMessageWakeReasonV2, pendingWakeStats: scope.pendingWakeStats });
    return scope.enqueuePendingWakeReasonV2Impl(...args);
  }
  scope.enqueuePendingWakeReasonV2 = enqueuePendingWakeReasonV2;
function armPendingWakeDrainV2(...args) {
    if (!scope.armPendingWakeDrainV2Impl) scope.armPendingWakeDrainV2Impl = createArmPendingWakeDrainV2({ oldestPendingWakeAtV2: scope.oldestPendingWakeAtV2, pendingWakeMaxWaitMs: scope.pendingWakeMaxWaitMs, drainPendingWakeV2: scope.drainPendingWakeV2 });
    return scope.armPendingWakeDrainV2Impl(...args);
  }
  scope.armPendingWakeDrainV2 = armPendingWakeDrainV2;
function recordIntimacyChangeV2(...args) {
    if (!scope.recordIntimacyChangeV2Impl) scope.recordIntimacyChangeV2Impl = createRecordIntimacyChangeV2({ fs: fs, INTIMACY_HISTORY_FILE: scope.INTIMACY_HISTORY_FILE });
    return scope.recordIntimacyChangeV2Impl(...args);
  }
  scope.recordIntimacyChangeV2 = recordIntimacyChangeV2;
function mergeMessageWakeReasonV2(...args) {
    if (!scope.mergeMessageWakeReasonV2Impl) scope.mergeMessageWakeReasonV2Impl = createMergeMessageWakeReasonV2({ wakePriorityV2: scope.wakePriorityV2 });
    return scope.mergeMessageWakeReasonV2Impl(...args);
  }
  scope.mergeMessageWakeReasonV2 = mergeMessageWakeReasonV2;

  return false;
}
