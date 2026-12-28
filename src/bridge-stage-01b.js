import { default as fs } from 'node:fs';
import { createHandleToolAuthCommand } from './bridge-handle-tool-auth-command.js';
import { createFlushToolAuthPending } from './bridge-flush-tool-auth-pending.js';
import { createHandleToolAuthVerdict } from './bridge-handle-tool-auth-verdict.js';
import { applyDesireVerdict } from './permission-lib.js';
import { createHandleIncoming } from './bridge-incoming-handler.js';
import { log, logThrottled } from './bridge-log.js';
import { modeAllowed, clearThrottleStreak, lastSendSucceeded, stripUnknownFaceTags } from './bridge-islands-peel-2.js';
import { noteVenue as noteRuntimeVenue } from './runtime/runtime-event-bridge.mjs';
import { segmentsToText, extractMediaFromSegments } from './message-segments.js';
import { appendEpisode as appendEpisodeRow } from './memory/memory-episode-store.mjs';
import { messageMediaStore, pending, modelAppliedSessions, collectors, queued, seenForwardIds, lastSpeakerQq, turnGates, pendingRotateOnTurnStart, pluginProxyWaiters, allFailStreak, modelChainCapFails, modelChainCursor, modelChainDemotedAt, promptOverflowAscendAt, promptOverflowStreak, tierQuotaStrikes } from './bridge-state.js';
import { latestRecallable, takeBack } from './egress-guard-lib.js';
import { createOwnerCommands } from './bridge-owner-commands.js';
import { canArchiveSession, clearPendingWakeDrainV2 } from './bridge-pure-utils-misc.js';
import { sanitizeRoleName } from './text/text-guards.js';
import { countBegsToday, describeCooldown, parseFeedCommand, detectRedPacket } from './food-bank.js';
import { ownerView as ownerTodoView, markDone as markOwnerTodoDone } from './owner/owner-todo-lib.js';
import { createReserved2Inbound } from './bridge-reserved2-inbound.js';
import { extractForwardIds } from './forward.js';
import { createSocialLegacyInbound } from './bridge-social-legacy-inbound.js';
import { isImageMedia } from './auto-viewed-image-lib.js';
import { decideWake, SCENES as WAKE_SCENES, formatScoreLine } from './wake/wake-score.js';
import { createTurnGate } from './turn-gate.js';
import { speakerLabelOf, pronounHintFor, clearAllTurnMarkers, acknowledgeMessagesV2, planSocialTimeline, preprocessPaths } from './bridge-islands-peel-1.js';
import { SENSITIVE_RE } from './sensitive.js';
import { mdToPlain, truncateText } from './md-to-plain.js';
import { createHandlePendingAnswer } from './bridge-handle-pending-answer.js';
import { createHandlePokeNotice } from './bridge-poke-notice.js';
import { createRegisterPending } from './bridge-register-pending.js';
import { createRunPendingRetire } from './bridge-run-pending-retire.js';
import { createTrackTurnEvent } from './bridge-track-turn-event.js';
import { createTurnCollector, resolveDshApiPort } from './dsh/dsh-client.js';
import { createResyncDshBaseUrl } from './bridge-dsh-resync.js';
import { default as path } from 'node:path';
import { spawnButlerAuto } from './butler-trigger.js';
import { createMuxHandleToolEvents } from './mux/mux-handle-tool-events.js';
import { createMuxHandleTurnEnd } from './mux/mux-handle-turn-end.js';
import { describeHits, sanitizeOutbound } from './outbound/outbound-guard.js';
import { buildNoSendRetryPrompt, classifyInternalMonologue, detectNonReply, looksLikeChatReply, sanitizeOutgoingBubbles, splitChatBubbles, stripDispatchNarration, stripStageDirections } from './reply/reply-quality.js';
import { isPromptOverflowError } from './bridge-text-utils.js';
import { maybeAutoReflect } from './experience/experience-autoreflect.js';
import { resolveProvider, createOneBotClient, resolveOneBotAuth } from './onebot-provider.js';
import { createArchiveRecallEvent } from './bridge-archive-recall-event.js';
import { appendRecallArchive } from './recall-archive.js';
import { createApplyHealedTokens } from './bridge-apply-healed-tokens.js';
import { persistSnowLumaEndpoint, persistToken } from './snowluma-conn.js';
import { createSyncTokenToFile } from './bridge-sync-token-to-file.js';
import { createHealTokenIfStale } from './bridge-heal-token-if-stale.js';
import { pruneOldDays as pruneChatDays } from './chat-day-archive.js';
// 阶段函数：runStage01b（原 D:/qq-bridge-split/src/bridge-stage-01.js L690~L1335，共 646 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage01b(__ctx) {
  const { scope } = __ctx;
function readToolPending() {
    try {
      const rows = JSON.parse(fs.readFileSync(scope.TOOL_PENDING_PATH, 'utf8'));
      return Array.isArray(rows) ? rows : [];
    } catch { return []; }
  }
  function saveToolPending(rows) {
    const list = (Array.isArray(rows) ? rows : []).filter(Boolean).slice(-200);
    fs.mkdirSync(scope.STATE_DIR, { recursive: true });
    const tmp = `${scope.TOOL_PENDING_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, scope.TOOL_PENDING_PATH);
  }
  // 函数体已搬到 src/bridge-handle-tool-auth-command.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let handleToolAuthCommandImpl = null;
  function handleToolAuthCommand(...args) {
    if (!handleToolAuthCommandImpl) handleToolAuthCommandImpl = createHandleToolAuthCommand({ issueToolToken: scope.issueToolToken, sendToQQ: scope.sendToQQ });
    return handleToolAuthCommandImpl(...args);
  }
  // 挂起请求：工具闸落一条 pending，桥接私聊老大；老大回「同意」才签令牌。
  // 函数体已搬到 src/bridge-flush-tool-auth-pending.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let flushToolAuthPendingImpl = null;
  async function flushToolAuthPending(...args) {
    if (!flushToolAuthPendingImpl) flushToolAuthPendingImpl = createFlushToolAuthPending({ readToolPending, sendToQQ: scope.sendToQQ, saveToolPending, cfg: scope.cfg });
    return flushToolAuthPendingImpl(...args);
  }
  // 函数体已搬到 src/bridge-handle-tool-auth-verdict.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let handleToolAuthVerdictImpl = null;
  function handleToolAuthVerdict(...args) {
    if (!handleToolAuthVerdictImpl) handleToolAuthVerdictImpl = createHandleToolAuthVerdict({ readToolPending, issueToolToken: scope.issueToolToken, sendToQQ: scope.sendToQQ, saveToolPending });
    return handleToolAuthVerdictImpl(...args);
  }

  // 欲望申请审批（2026-12-06）：和 DSH 的 pending 工具审批分开。
  // 只认老大在发起申请的那个会话里回的一句「行/可以/不行」；歧义保持 pending，话题一变就作废。
  async function handleDesireVerdict(text, key, isOwner) {
    const r = applyDesireVerdict(scope.STATE_DIR, { text, key, isOwner, at: Date.now() }, { cfg: scope.cfg });
    if (!r.consumed) return false;
    if (r.outcome === 'granted') await scope.sendToQQ(key, '好，这件事可以。');
    else if (r.outcome === 'denied') await scope.sendToQQ(key, '好，那这件事先不做了。');
    return true;
  }
// 20 秒轮询一次申请单（unref：不拖住进程退出）。
try {
  const procPollTimer = setInterval(() => { scope.pollProcessRequest().catch(() => {}); }, 20000);
  if (typeof procPollTimer.unref === 'function') procPollTimer.unref();
} catch { /* 定时器建不起来也不影响主流程 */ }
// 10 秒轮询一次工具授权挂起请求：有新的就私聊老大，不重复发。
try {
  const toolAuthTimer = setInterval(() => { flushToolAuthPending().catch(() => {}); }, 10000);
  if (typeof toolAuthTimer.unref === 'function') toolAuthTimer.unref();
  flushToolAuthPending().catch(() => {});
} catch { /* 定时器建不起来也不影响主流程 */ }

  // QQ 消息 → DSH prompt
  // 函数体已搬到 src/bridge-incoming-handler.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let handleIncomingImpl = null;
  async function handleIncoming(...args) {
    if (!handleIncomingImpl) handleIncomingImpl = createHandleIncoming({ log: log, modeAllowed: modeAllowed, noteRuntimeVenue: noteRuntimeVenue, segmentsToText: segmentsToText, appendEpisodeRow: appendEpisodeRow, extractMediaFromSegments: extractMediaFromSegments, messageMediaStore: messageMediaStore, latestRecallable: latestRecallable, takeBack: takeBack, pending: pending, createOwnerCommands: createOwnerCommands, modelAppliedSessions: modelAppliedSessions, collectors: collectors, queued: queued, seenForwardIds: seenForwardIds, canArchiveSession: canArchiveSession, sanitizeRoleName: sanitizeRoleName, countBegsToday: countBegsToday, describeCooldown: describeCooldown, parseFeedCommand: parseFeedCommand, ownerTodoView: ownerTodoView, markOwnerTodoDone: markOwnerTodoDone, createReserved2Inbound: createReserved2Inbound, extractForwardIds: extractForwardIds, lastSpeakerQq: lastSpeakerQq, detectRedPacket: detectRedPacket, createSocialLegacyInbound: createSocialLegacyInbound, isImageMedia: isImageMedia, decideWake: decideWake, WAKE_SCENES: WAKE_SCENES, createTurnGate: createTurnGate, turnGates: turnGates, formatScoreLine: formatScoreLine, speakerLabelOf: speakerLabelOf, pronounHintFor: pronounHintFor, SENSITIVE_RE: SENSITIVE_RE, logThrottled: logThrottled, mdToPlain: mdToPlain, updateAffinityForMessage: scope.updateAffinityForMessage, resolveGroupMemberName: scope.resolveGroupMemberName, resolveReplyInfo: scope.resolveReplyInfo, onebotHttpAction: scope.onebotHttpAction, maybeGrantDesktopLease: scope.maybeGrantDesktopLease, isQuoteTargetSelf: scope.isQuoteTargetSelf, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, handleProcessVerdict: scope.handleProcessVerdict, sendToQQ: scope.sendToQQ, onebotDeleteMessage: scope.onebotDeleteMessage, handlePendingAnswer, handleToolAuthCommand, handleToolAuthVerdict, handleDesireVerdict, cancelPendingEntry: scope.cancelPendingEntry, drainPromptQueue: scope.drainPromptQueue, cancelSocialTimers: scope.cancelSocialTimers, clearSocialV2Timers: scope.clearSocialV2Timers, dropPendingWakeKey: scope.dropPendingWakeKey, saveSocialV2State: scope.saveSocialV2State, groupBudgetOf: scope.groupBudgetOf, todayFeed: scope.todayFeed, getSocialV2State: scope.getSocialV2State, begCooldownRemainOf: scope.begCooldownRemainOf, recordFeed: scope.recordFeed, isDuplicateInbound: scope.isDuplicateInbound, appendSocialV2Message: scope.appendSocialV2Message, feedSlangWindow: scope.feedSlangWindow, updateEmotionForMessage: scope.updateEmotionForMessage, recordRelationshipSignals: scope.recordRelationshipSignals, absorbPendingTopic: scope.absorbPendingTopic, scheduleWakeV2: scope.scheduleWakeV2, roleHintForTurn: scope.roleHintForTurn, mediaHintFor: scope.mediaHintFor, isSocialEnabled: scope.isSocialEnabled, appendRecentMessage: scope.appendRecentMessage, fetchMediaData: scope.fetchMediaData, autoRememberViewed: scope.autoRememberViewed, socialState: scope.socialState, appendSummary: scope.appendSummary, triggerActiveDurationExit: scope.triggerActiveDurationExit, scheduleSocialReply: scope.scheduleSocialReply, isDirectAddress: scope.isDirectAddress, wakeScoreConfig: scope.wakeScoreConfig, pendingTopicsFor: scope.pendingTopicsFor, enterActive: scope.enterActive, buildContextBlock: scope.buildContextBlock, deliverPrompt: scope.deliverPrompt, withSlangContext: scope.withSlangContext, resolveMediaList: scope.resolveMediaList, ensureTurnModel: scope.ensureTurnModel, isCurrentSession: scope.isCurrentSession, shouldAuditKey: scope.shouldAuditKey, isModelSideReject: scope.isModelSideReject, recordDeliveryFailure: scope.recordDeliveryFailure, isOwnPrivateKey: scope.isOwnPrivateKey, shouldNoticeDelivery: scope.shouldNoticeDelivery, auditAndSend: scope.auditAndSend, currentMode: scope.currentMode, MAX_MEDIA_STORE_PER_KEY: scope.MAX_MEDIA_STORE_PER_KEY, reverse: scope.reverse, sendToolSucceededSessions: scope.sendToolSucceededSessions, pendingSendToolCalls: scope.pendingSendToolCalls, v2TurnStartAt: scope.v2TurnStartAt, turnLeaseNoted: scope.turnLeaseNoted, toolCallNames: scope.toolCallNames, social: scope.social, queuedHintAt: scope.queuedHintAt, sessionPromises: scope.sessionPromises, slangWindows: scope.slangWindows, slangExtractionCooldowns: scope.slangExtractionCooldowns, slangSubmitTimes: scope.slangSubmitTimes, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, markReadCalledKeys: scope.markReadCalledKeys, wakeConfigMissCount: scope.wakeConfigMissCount, socialV2: scope.socialV2, api: scope.api, FOOD_CFG: scope.FOOD_CFG, dshReady: scope.dshReady, QUEUE_MAX: scope.QUEUE_MAX, QUEUE_HINT_COOLDOWN_MS: scope.QUEUE_HINT_COOLDOWN_MS, enqueueForRetry: scope.enqueueForRetry , convKey: scope.convKey, allowed: scope.allowed, EPISODE_DIR: scope.EPISODE_DIR, readRoleState: scope.readRoleState, STATE_DIR: scope.STATE_DIR, appendActivity: scope.appendActivity, forgetAgentToken: scope.forgetAgentToken, saveState: scope.saveState, withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, writeRoleState: scope.writeRoleState, ROOT: scope.ROOT, evaluateWakeTriggerV2: scope.evaluateWakeTriggerV2, DIRECTION_HINT: scope.DIRECTION_HINT, MULTI_MSG_HINT: scope.MULTI_MSG_HINT, SILENT_MARKER: scope.SILENT_MARKER, ensureSession: scope.ensureSession, getState: () => scope.state, getSessionEpoch: () => scope.sessionEpoch, setSessionEpoch: (v) => { scope.sessionEpoch = v; }, getPending: () => pending, getCurrentMode: () => scope.currentMode, getDshReady: () => scope.dshReady });
    return handleIncomingImpl(...args);
  }

  // 取消/拒绝一个挂起的提问或审批，并给 DSH 回执（超时、被新请求覆盖时使用）
  // 函数体已搬到 src/bridge-cancel-pending-entry.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.cancelPendingEntryImpl = null;
  // cancelPendingEntry 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 回答挂起的提问/审批
  // 函数体已搬到 src/bridge-handle-pending-answer.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let handlePendingAnswerImpl = null;
  async function handlePendingAnswer(...args) {
    if (!handlePendingAnswerImpl) handlePendingAnswerImpl = createHandlePendingAnswer({ log: log, pending: pending, sendToQQ: scope.sendToQQ, api: scope.api , APPROVE_WORDS: scope.APPROVE_WORDS, REJECT_WORDS: scope.REJECT_WORDS, getPending: () => pending });
    return handlePendingAnswerImpl(...args);
  }

  // 二代拍一拍（notify/poke）事件处理：写入消息流并按需唤醒。
  // 函数体已搬到 src/bridge-poke-notice.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let handlePokeNoticeImpl = null;
  async function handlePokeNotice(...args) {
    if (!handlePokeNoticeImpl) handlePokeNoticeImpl = createHandlePokeNotice({ log: log, modeAllowed: modeAllowed, convKey: scope.convKey, appendActivity: scope.appendActivity, resolveGroupMemberName: scope.resolveGroupMemberName, appendSocialV2Poke: scope.appendSocialV2Poke, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, scheduleWakeV2: scope.scheduleWakeV2, cfg: scope.cfg, currentMode: scope.currentMode, socialV2: scope.socialV2 });
    return handlePokeNoticeImpl(...args);
  }

  // 函数体已搬到 src/bridge-register-pending.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let registerPendingImpl = null;
  async function registerPending(...args) {
    if (!registerPendingImpl) registerPendingImpl = createRegisterPending({ pending: pending, log: log, cancelPendingEntry: scope.cancelPendingEntry, sendToQQ: scope.sendToQQ, cfg: scope.cfg });
    return registerPendingImpl(...args);
  }

  // DSH 事件流 → QQ

  /**
   * 把一条 session/event 喂给该会话的 turn collector，并维护 collectors 的生命周期。
   *
   * 两条不变量（都曾被真实故障踩过）：
   *   ① 只为 turn/start 建 collector —— 任何事件都建的话，一条重连后补发的
   *      assistant/message 就会留下永不结束的空 collector，而「会话是否繁忙」正是按
   *      collectors.has() 判断的 ⇒ 这个会话从此再也收不到唤醒；
   *   ② turn/end 即使没有匹配的 turn/start（重连快照没带上）也要清掉已成空壳的
   *      collector，否则同样会永久繁忙。
   */
  /**
   * 回合结束时处理「待轮换」标记（2026-10-29）。
   * 热点群长期 busy，唤醒时判忙就跳过轮换 ⇒ 上下文只增不减。这里在回合真正收尾时补做。
   */
  // 函数体已搬到 src/bridge-run-pending-retire.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let runPendingRetireImpl = null;
  function runPendingRetire(...args) {
    if (!runPendingRetireImpl) runPendingRetireImpl = createRunPendingRetire({ log: log, retireSession: scope.retireSession, reverse: scope.reverse, pendingRetireKeys: scope.pendingRetireKeys });
    return runPendingRetireImpl(...args);
  }

  // 函数体已搬到 src/bridge-track-turn-event.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let trackTurnEventImpl = null;
  function trackTurnEvent(...args) {
    if (!trackTurnEventImpl) trackTurnEventImpl = createTrackTurnEvent({ pendingRotateOnTurnStart: pendingRotateOnTurnStart, collectors: collectors, createTurnCollector: createTurnCollector, currentContextTokens: scope.currentContextTokens, compactionTriggerTokens: scope.compactionTriggerTokens, compactionGuardCfg: scope.compactionGuardCfg, scheduleSessionRotateBeforeCompaction: scope.scheduleSessionRotateBeforeCompaction, runPendingRetire, maybeRotateBeforeCompaction: scope.maybeRotateBeforeCompaction, turnLastEventAt: scope.turnLastEventAt, reverse: scope.reverse, turnWaitCounts: scope.turnWaitCounts, v2TurnStartAt: scope.v2TurnStartAt, turnLeaseNoted: scope.turnLeaseNoted , canonicalV2Key: scope.canonicalV2Key});
    return trackTurnEventImpl(...args);
  }
  // 白盒测试面：原先只活在 main() 作用域，拆分后 harness 从 S 上取不到（test-audit-regressions R5 报
  // `h.trackTurnEvent is not a function`）。01b 的 scope 就是 S 本身（01 用 defineProperties 扩的活视图），挂上即可。
  scope.trackTurnEvent = trackTurnEvent;

  /**
   * 把 baseUrl 拉回 DSH 真实在听的端口（2026-10-31 端口漂移根治）。
   *
   * 事故现场：22:28~22:37 之间 DSH 桌面版换了 5 次端口
   * （65285 → 57698 → 51093 → 55742 → 50652，每次都是 server 子进程重建）。
   * 桥接的 baseUrl 是启动时的快照，于是它一直去连一个**已经没人监听**的地址：
   * 表现为每 30 秒一条「连上 → 0 帧 → 结束」，invalidateAuth 重铸也没用
   * （凭据是好的，地址是死的），所有唤醒卡在「等待 DSH 恢复后补投」，
   * 私聊直接 `fetch failed` —— 用户侧看到的就是「它前言不搭后语 / 没答上来」。
   *
   * 旧的处理方式是外部 dsh-port-watchdog 改 config 后**杀掉桥接重启**，
   * 代价是全部会话状态（turn 起始时间、pendingWake、长轮询租约）随进程一起蒸发。
   * 这里改成桥接自己就地发现 + 就地切换：只丢一次重连，不丢上下文。
   *
   * 注意：Cookie 名与签名载荷都绑 `host:port`（authority），所以**必须连凭据一起重铸**，
   * 否则连上新端口也会 401。这也是为什么不能只改 baseUrl。
   */
  let lastDshPortProbeAt = 0;
  // 函数体已搬到 src/bridge-dsh-resync.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let resyncDshBaseUrlImpl = null;
  async function resyncDshBaseUrl(...args) {
    if (!resyncDshBaseUrlImpl) resyncDshBaseUrlImpl = createResyncDshBaseUrl({ resolveDshApiPort: resolveDshApiPort, log: log, path: path, clearAllTurnMarkers: clearAllTurnMarkers, collectors: collectors, spawnButlerAuto: spawnButlerAuto, readConfigObject: scope.readConfigObject, ROOT: scope.ROOT, atomicWriteJson: scope.atomicWriteJson, flushButlerNotification: scope.flushButlerNotification, v2TurnStartAt: scope.v2TurnStartAt, turnLastEventAt: scope.turnLastEventAt, turnLeaseNoted: scope.turnLeaseNoted, turnHardLimitNoted: scope.turnHardLimitNoted, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeSince: scope.pendingWakeSince , getState: () => scope.state, getApi: () => scope.api, getCfg: () => scope.cfg, getLastDshPortProbeAt: () => lastDshPortProbeAt, setLastDshPortProbeAt: (v) => { lastDshPortProbeAt = v; } });
    return resyncDshBaseUrlImpl(...args);
  }

  async function pumpMux() {
  let createMuxHandleTurnEndImpl = null;
  let createMuxHandleToolEventsImpl = null;
    // 事件流重连退避：DSH 侧流被立刻关闭时（例如版本不兼容，见 issue #34），
    // 固定 3 秒重连会以每分钟 20 行的速度刷屏，真正有用的错误反而被淹没。
    let retryMs = 3000;
    let failureStreak = 0;
    for (;;) {
      let framesThisStream = 0;
      // 每次重连前先对齐端口：DSH 桌面版重启会换一个随机端口，
      // 端口漂了就算凭据再好也只会「连上 → 0 帧」。这里探到变化就地切换，
      // 成本约 60~120ms，而本循环只在断流后才会转，正常时几十分钟才走一次。
      try { await resyncDshBaseUrl(); } catch (error) {
        log(`[mux] 端口对齐异常（继续用当前地址重连）：${error?.message ?? error}`);
      }
      try {
        // 连之前把「连的方式」记一笔（2026-10-31）：排查 0 帧断流时，
        // baseUrl 对不对、走的是铸造 Cookie 还是 launch token、令牌在不在，
        // 这三项能直接区分「连错端口」「凭据失效」「协议不匹配」，都不用猜。
        log(`连接 DSH 事件流…（${scope.api.baseUrl}｜鉴权 ${scope.api._strategy ?? '未确定'}`
          + `｜cookie ${scope.api.cookie ? `${scope.api.cookie.length} 字符` : '无'}`
          + `｜launch token ${scope.api.launchToken ? '有' : '无'}`
          + `｜显式 token ${scope.api.tokenExplicit ? '是' : '否'}）`);
        for await (const envelope of scope.api.events.mux({})) {
          framesThisStream += 1;
          const frame = envelope.payload;
          // 会话开场快照：只喂 token 账本。它含**历史** turn/end，绝不能让它们走
          // session/event 通道 —— 否则桥接会把早已结束的回合当成新回合去发 QQ 回复。
          if (frame.type === 'session/snapshot') {
            scope.recordSessionSnapshot(frame.sessionId, frame.snapshot);
            continue;
          }
          if (frame.type === 'session/event') {
            // Token 记账放在最前面：无论会话是否仍属当前模式/是否学习会话，
            // 花掉的钱都是真的，都必须入账（归属由 resolveKey 决定）。
            scope.recordSessionUsage(frame.sessionId, frame.event);
            // 会话代理（qoder 等插件式 provider）靠这里取回话：主泵是唯一的事件消费者。
            const proxyWaiter = pluginProxyWaiters.get(frame.sessionId);
            if (proxyWaiter) proxyWaiter(frame.event);
            const key = scope.reverse.get(frame.sessionId);
            if (!key) {
              // 黑话学习会话：只收集 turn，不发送 QQ，并唤醒等待中的学习任务。
              if (scope.learnerSessions.has(frame.sessionId)) {
                // 与主 collector 同样的道理（issue #26 的补充）：**只有 turn/start 才建** collector。
                // 迟到事件（session/end-seed、session/title、model/selection…）不会有 turn/end，
                // 若在这里顺手建一个，它会永远留在 learnerCollectors 里并吞掉后续 turn 事件，
                // 等待者要么拿不到结果、要么拿到错位的文本。
                let learnerCollector = scope.learnerCollectors.get(frame.sessionId) ?? null;
                if (!learnerCollector && frame.event.type === 'turn/start') {
                  learnerCollector = createTurnCollector();
                  scope.learnerCollectors.set(frame.sessionId, learnerCollector);
                }
                const learnerEnded = learnerCollector ? learnerCollector.push(frame.event) : null;
                if (learnerEnded) {
                  scope.learnerCollectors.delete(frame.sessionId);
                  const waiters = scope.learnerWaiters.get(frame.sessionId) ?? [];
                  const waiter = waiters.shift();
                  if (waiters.length === 0) scope.learnerWaiters.delete(frame.sessionId);
                  if (waiter) {
                    clearTimeout(waiter.timer);
                    if (learnerEnded.reason.kind === 'completed' && learnerEnded.text.trim()) {
                      waiter.resolve(learnerEnded.text);
                    } else {
                      // 把 DSH 侧给的错误正文带出来：以前只打 kind（'error'），
                      // 429/额度/上下文超长全长得一样，排查只能靠猜。
                      const detail = learnerEnded.reason.error?.message
                        ? '｜' + String(learnerEnded.reason.error.message).slice(0, 300)
                        : '';
                      waiter.reject(new Error(`学习会话 turn 未正常完成：${learnerEnded.reason.kind}${detail}`));
                    }
                  }
                  // 旧学习会话 turn 结束后从集合移除，避免残留
                  // 大厅会话要长期复用（一个人一个会话），不能被 learner 的回收逻辑删掉。
                  if (frame.sessionId !== scope.slangLearnerSessionId) {
                    scope.learnerSessions.delete(frame.sessionId);
                  }
                }
              }
              continue;
            }
            // 追踪当前 turn 是否成功调用过 MCP 发送类工具：
            if (!scope.isCurrentSession(key, frame.sessionId)) continue;
            // 恒定段去重的失效信号（2026-11-13）：压缩会把旧的注入折进摘要，
            // 一旦发生，"上文那份记忆"就不在了 —— 下一轮必须全量重发，
            // 否则模型看到"未变化，沿用上文"却找不到上文，等于凭空丢了记忆。
            // start 和 end 都标：start 之后若本轮就排队唤醒，也不会漏。
            if (frame.event.type === 'compaction/start' || frame.event.type === 'compaction/end') {
              // 2026-11-13 加日志：以前 start/end 都只走 markStableInjectDirty，打出来是同一句
              // 「上下文已压缩」，成功和失败一个样 —— 11-06 那 171 次
              // 「summary is not smaller than the shadowed content」在日志里完全看不出来。
              // 这里按插件源码（_compaction-basic.js）的实际载荷记：end 成功只有 compactionId，
              // 失败会多一个 error（errorChain 结构）。记 id 还能认出「同一 id 被重放」。
              let compactionFailed = false;
              try {
                const ev = frame.event;
                const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
                const id = String(d.compactionId ?? '').slice(0, 8) || '-';
                if (ev.type === 'compaction/end') {
                  let errText = '';
                  if (d.error) {
                    try {
                      errText = typeof d.error === 'string' ? d.error : JSON.stringify(d.error);
                    } catch {
                      errText = String(d.error);
                    }
                  }
                  compactionFailed = !!errText;
                  log(errText
                    ? `[压缩] ${key} 结束 id=${id}｜失败：${errText.replace(/\s+/g, ' ').slice(0, 400)}`
                    : `[压缩] ${key} 结束 id=${id}｜成功`);
                } else {
                  log(`[压缩] ${key} 开始 id=${id}｜turn=${String(d.turn ?? '-')}`);
                }
              } catch (error) {
                log(`[压缩] 记录事件失败 ${key}: ${error?.message ?? error}`);
              }
              scope.markStableInjectDirty(key);
              // 人设份量比记忆段重得多，压缩后同样必须整份重发：摘要里只剩"她是谁"的轮廓，
              // 光留一行指针就会让她照着不存在的上文演。
              // 但只有**压缩成功**才需要重发：失败意味着上文没被摘要替换，条款还在，
              // 置脏只会让下一轮白白整份照发。现场 2026-12-26 群聊那个会话从 20:40
              // 到 21:11 连 7 轮判「压缩后重发」2235 字，起因是一次成功后紧跟两次
              // "summary is not smaller than the shadowed content" 的失败重试。
              if (!compactionFailed) scope.markRoleInjectDirty(key);
            }
            // 只有“发送成功”才跳过自动转发；如果工具调用失败，仍允许 AI 的文本正常发出。
            if (frame.event.type === 'turn/start') {
              // 轮次推进（2026-11-12）：turn/start 会因 DSH 重连被整段重放（见下方注释），
              // 所以用 turnId/turn 号去重；拿不到就退回时间戳——宁可轮次号偏大，
              // 也不能让 step 在重放时被错误归零。
              const tsTurnKey = frame.event.data?.turnId ?? frame.event.data?.turn ?? null;
              const tsKeyStr = tsTurnKey == null ? String(Date.now()) : String(tsTurnKey);
              if (scope.toolTurnKey.get(frame.sessionId) !== tsKeyStr) {
                scope.toolTurnKey.set(frame.sessionId, tsKeyStr);
                scope.toolTurnSeq.set(frame.sessionId, (scope.toolTurnSeq.get(frame.sessionId) || 0) + 1);
                scope.toolTurnStep.set(frame.sessionId, 0);
                // 这行在 CI 里物理走不到：白盒 harness 把 runStage01b 整段桩成 async () => false，函数体一行都不执行（登记见 scripts/coverage-ignore-allow.json）
                /* node:coverage ignore next */
                scope.toolTurnRepeat.delete(frame.sessionId);
                scope.toolCallAxis.delete(frame.sessionId);
              }
              scope.sendToolSucceededSessions.delete(frame.sessionId);
              scope.pendingSendToolCalls.delete(frame.sessionId);
              scope.turnToolIntentNames.delete(frame.sessionId);
              scope.pendingIntentToolCalls.delete(frame.sessionId);
              // 起始时间只在「还没有」时写入，**不能无条件覆盖**。
              // DSH 每次重连都会重放事件流快照里的 turn/start，无条件覆盖会让
              // 起始时间被反复刷新 → TURN_BUSY_LEASE_MS（3 分钟）永远不到期
              // → 该会话被永久判忙 → 群聊和私聊的唤醒全部被「原因=turn」堵死。
              // 实测 22:04 重连后 turn 31 一直判忙到 22:19 之后仍未解除。
              // 保留首次起始时间即可：租约到期后自动解除忙碌，晚到的 turn/end 仍会清 collector。
              if (!scope.v2TurnStartAt.has(frame.sessionId)) {
                scope.v2TurnStartAt.set(frame.sessionId, Date.now());
              }
              scope.turnLeaseNoted.delete(frame.sessionId);
            }
            if (!createMuxHandleToolEventsImpl) createMuxHandleToolEventsImpl = createMuxHandleToolEvents({ QQ_TOOL_RE: scope.QQ_TOOL_RE, appendToolLog: scope.appendToolLog, deliverPrompt: scope.deliverPrompt, isSendToolName: scope.isSendToolName, log: log, markTurnVoided: scope.markTurnVoided, pendingIntentToolCalls: scope.pendingIntentToolCalls, pendingSendToolCalls: scope.pendingSendToolCalls, recordToolCallAxis: scope.recordToolCallAxis, sanitizeToolArgs: scope.sanitizeToolArgs, sendToolSucceededSessions: scope.sendToolSucceededSessions, tokenReissueAt: scope.tokenReissueAt, toolCallAxis: scope.toolCallAxis, toolCallNames: scope.toolCallNames, toolNameReissueAt: scope.toolNameReissueAt, toolNameReissueCount: scope.toolNameReissueCount, toolTurnSeq: scope.toolTurnSeq, toolTurnRepeat: scope.toolTurnRepeat, forceBreakStuckTurn: scope.forceBreakStuckTurn, cfg: scope.cfg, turnToolIntentNames: scope.turnToolIntentNames });
            await createMuxHandleToolEventsImpl({ frame, key });
            // collector 生命周期见 trackTurnEvent()：只为 turn/start 建、空壳 turn/end 即清。
            const { ended } = trackTurnEvent(frame.sessionId, frame.event);
            if (ended) {
              if (!createMuxHandleTurnEndImpl) createMuxHandleTurnEndImpl = createMuxHandleTurnEnd({ getModelSelectionEpoch: () => scope.modelSelectionEpoch, setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; }, describeHits: describeHits, SILENT_MARKER: scope.SILENT_MARKER, CLOSE_TOOL_RE: scope.CLOSE_TOOL_RE, LOOK_ONLY_TOOL_RE: scope.LOOK_ONLY_TOOL_RE, SENSITIVE_RE: SENSITIVE_RE, SILENT_TURN_TIMEOUT_MS: scope.SILENT_TURN_TIMEOUT_MS, STATE_DIR: scope.STATE_DIR, acknowledgeMessagesV2: acknowledgeMessagesV2, addPendingWakeKey: scope.addPendingWakeKey, advanceModelChain: scope.advanceModelChain, allFailStreak: allFailStreak, appendActivity: scope.appendActivity, armPendingWakeLease: scope.armPendingWakeLease, buildNoSendRetryPrompt: buildNoSendRetryPrompt, buildWakeReminderPromptV2: scope.buildWakeReminderPromptV2, cfg: scope.cfg, clampKindCeiling: scope.clampKindCeiling, classifyInternalMonologue: classifyInternalMonologue, clearPendingWakeDrainV2: clearPendingWakeDrainV2, clearThrottleStreak: clearThrottleStreak, collectors: collectors, currentContextTokens: scope.currentContextTokens, currentMode: scope.currentMode, defaultWakeConfigV2: scope.defaultWakeConfigV2, deliverPrompt: scope.deliverPrompt, detectNonReply: detectNonReply, disarmPendingWakeLease: scope.disarmPendingWakeLease, dropPendingWakeKey: scope.dropPendingWakeKey, emptyTurnRetryCount: scope.emptyTurnRetryCount, emptyTurnStreak: scope.emptyTurnStreak, ensureChatModel: scope.ensureChatModel, ensureWakeableV2: scope.ensureWakeableV2, getSocialV2State: scope.getSocialV2State, handleModelFailure: scope.handleModelFailure, intelligentIntegration: scope.intelligentIntegration, isAccountGatedTier: scope.isAccountGatedTier, isCapacityErrorMsg: scope.isCapacityErrorMsg, isCurrentSession: scope.isCurrentSession, isModelRouteErrorMsg: scope.isModelRouteErrorMsg, isNetworkErrorMsg: scope.isNetworkErrorMsg, isPromptOverflowError: isPromptOverflowError, isSilentMarker: scope.isSilentMarker, isSocialEnabled: scope.isSocialEnabled, isUpstreamConnFailure: scope.isUpstreamConnFailure, isUpstreamSoftFailMsg: scope.isUpstreamSoftFailMsg, lastSendSucceeded: lastSendSucceeded, aiSent: scope.aiSent, log: log, logThrottled: logThrottled, looksLikeChatReply: looksLikeChatReply, markReadCalledKeys: scope.markReadCalledKeys, maybeAutoReflect: maybeAutoReflect, maybeRestoreModelChain: scope.maybeRestoreModelChain, mdToPlain: mdToPlain, modelChainCapFails: modelChainCapFails, modelChainCursor: modelChainCursor, modelChainDemotedAt: modelChainDemotedAt, modelSelectionEpoch: scope.modelSelectionEpoch, notifyOwnerOutboundBlocked: scope.notifyOwnerOutboundBlocked, outboundOptions: scope.outboundOptions, overflowAftershock: scope.overflowAftershock, pendingIntentToolCalls: scope.pendingIntentToolCalls, pendingSendToolCalls: scope.pendingSendToolCalls, pendingWakeKeys: scope.pendingWakeKeys, pickBiggerWindowTier: scope.pickBiggerWindowTier, planSocialTimeline: planSocialTimeline, preprocessPaths: preprocessPaths, promptOverflowAscendAt: promptOverflowAscendAt, promptOverflowStreak: promptOverflowStreak, recoverPromptOverflow: scope.recoverPromptOverflow, recoverSwitchCompactionFailure: scope.recoverSwitchCompactionFailure, replayPendingWakeReasonsV2: scope.replayPendingWakeReasonsV2, resolveSessionModel: scope.resolveSessionModel, restoredDeliveredTurns: scope.restoredDeliveredTurns, rollbackReadStateIfNoReplyV2: scope.rollbackReadStateIfNoReplyV2, salvageEnabled: scope.salvageEnabled, sanitizeOutbound: sanitizeOutbound, sanitizeOutgoingBubbles: sanitizeOutgoingBubbles, saveModelChainState: scope.saveModelChainState, saveSocialV2State: scope.saveSocialV2State, scheduleCapacityRetry: scope.scheduleCapacityRetry, scheduleSleepReflect: scope.scheduleSleepReflect, sendBurstToQQ: scope.sendBurstToQQ, sendToQQ: scope.sendToQQ, sendToolSucceededSessions: scope.sendToolSucceededSessions, shouldAuditKey: scope.shouldAuditKey, shouldBlockSilentReply: scope.shouldBlockSilentReply, sleep: scope.sleep, social: scope.social, socialState: scope.socialState, splitChatBubbles: splitChatBubbles, stripDispatchNarration: stripDispatchNarration, stripStageDirections: stripStageDirections, stripUnknownFaceTags: stripUnknownFaceTags, tierQuotaStrikes: tierQuotaStrikes, toolCallNames: scope.toolCallNames, turnDeliveredSeqs: scope.turnDeliveredSeqs, turnLeaseNoted: scope.turnLeaseNoted, turnToolIntentNames: scope.turnToolIntentNames, v2TurnStartAt: scope.v2TurnStartAt, voidedTurnSessions: scope.voidedTurnSessions, wakeConfigMissCount: scope.wakeConfigMissCount, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys                          });
              await createMuxHandleTurnEndImpl({ frame, key, ended });
            }
          } else if ((frame.type === 'question/requested' || frame.type === 'approval/requested') && scope.learnerSessions.has(frame.sessionId)) {
            // 黑话学习会话不应向用户提问/请求审批；自动跳过，避免阻塞学习任务。
            try {
              if (frame.type === 'question/requested') {
                await scope.api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: { answers: frame.questions.map((q) => ({ id: q.id, selected: [], custom: '' })) } }
                });
              } else {
                await scope.api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: 'rejected' }
                });
              }
              log('黑话学习会话自动跳过提问/审批');
            } catch (error) {
              log('自动响应学习会话提问/审批失败:', error?.message ?? error);
            }
          } else if (frame.type === 'question/requested') {
            const key = scope.reverse.get(frame.sessionId);
            if (!key) continue;
            if (!scope.isCurrentSession(key, frame.sessionId)) { await scope.cancelPendingEntry({ ...frame, kind: 'question' }); continue; }
            const lines = frame.questions.map((q, i) => {
              const qText = String(q.question ?? '');
              const sensitive = scope.shouldAuditKey(key) && SENSITIVE_RE.test(qText);
              if (sensitive) log(`⚠️ 提问文本含敏感信息，已隐藏 (${key})`);
              const safeQuestion = sensitive ? '（含敏感信息，已隐藏）' : qText;
              let s = `${i + 1}. ${safeQuestion}`;
              if (q.options?.length) {
                const opts = q.options.map((o) => {
                  const label = String(o.label ?? '');
                  const optSensitive = scope.shouldAuditKey(key) && SENSITIVE_RE.test(label);
                  if (optSensitive) log(`⚠️ 提问选项含敏感信息，已隐藏 (${key})`);
                  return `「${optSensitive ? '（含敏感信息，已隐藏）' : label}」`;
                });
                s += '\n   ' + opts.join(' ');
              }
              return s;
            });
            await scope.sendToQQ(key, '❓ agent 需要你回答：\n' + lines.join('\n') + '\n（直接回复选项文字或输入你的回答）');
            await registerPending(key, { kind: 'question', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, questions: frame.questions });
          } else if (frame.type === 'approval/requested') {
            const key = scope.reverse.get(frame.sessionId);
            if (!key) continue;
            if (!scope.isCurrentSession(key, frame.sessionId)) { await scope.cancelPendingEntry({ ...frame, kind: 'approval' }); continue; }
            const rawReason = frame.reason ?? '';
            const sensitiveReason = scope.shouldAuditKey(key) && SENSITIVE_RE.test(rawReason);
            if (sensitiveReason) log(`⚠️ 审批理由含敏感信息，已隐藏 (${key})`);
            const safeReason = sensitiveReason ? '（含敏感信息，已隐藏）' : rawReason;
            const reason = safeReason ? `\n理由：${safeReason}` : '';
            const rawToolName = frame.toolName ?? '';
            const sensitiveTool = scope.shouldAuditKey(key) && SENSITIVE_RE.test(rawToolName);
            if (sensitiveTool) log(`⚠️ 审批工具名含敏感信息，已隐藏 (${key})`);
            const safeToolName = sensitiveTool ? '（含敏感信息，已隐藏）' : rawToolName;
            await scope.sendToQQ(key, `🔐 agent 请求审批：${safeToolName}${reason}\n回复「通过」或「拒绝」`);
            await registerPending(key, { kind: 'approval', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, toolName: frame.toolName });
          } else if (frame.type === 'stream/error') {
            log('事件流错误:', frame.error);
          }
        }
        // 流正常关闭（服务端主动断开）不会抛错。以前这里什么都不打，日志看起来
        // 就像「连上了、然后又连一次」，完全看不出 DSH 把流关了。
        log(`DSH 事件流已结束（本次收到 ${framesThisStream} 帧）`);
      } catch (error) {
        log('事件流中断:', error?.message ?? error);
      } finally {
        // WebSocket 正常关闭和异常中断都会走到这里；必须清掉旧 turn 相关状态，
        // 否则重连后旧 collector/标记残留会导致回复重复累加或误判。
        collectors.clear(); // 清除旧 turn collector，避免重连后残留导致重复累加
        scope.social.silentTurns.clear(); // 清除未消费的摘要静默名额，避免重连后吞掉正常回复
        scope.sendToolSucceededSessions.clear();
        scope.pendingSendToolCalls.clear();
        scope.v2TurnStartAt.clear();
        scope.toolCallNames.clear();
        scope.pendingWakeKeys.clear();
        scope.pendingWakeSince.clear();
        scope.clearAllPendingWakeLeases();
        scope.social.exitingSessions.clear();
        scope.wakeConfigUpdatedKeys.clear();
        scope.markReadCalledKeys.clear();
        scope.wakeConfigMissCount.clear();
        // 长轮询（qq_wait_for_messages）的租约也要清：它的 req.on('close') 在事件流
        // 断开时不一定触发，残留租约会用 429 卡住该会话最长 15 分钟的等待工具。
        scope.activeWaits.clear();
      }
      if (framesThisStream > 0) {
        failureStreak = 0;
        retryMs = 3000;
      } else {
        failureStreak += 1;
        // 2026-11-21 根修：退避上限 30s → 10s。DSH 重启后 API 口往往要 1~2 分钟才真正监听起来，
        // 桥接这一侧唯一能压缩的就是「API 一就绪，多久发现」。30s 会让家会话在重启后白等半分钟；
        // 10s 仍能避免固定 3s 刷屏（6 行/分钟），代价可接受。
        retryMs = Math.min(10000, retryMs * 2);
        // 「连上就断、一帧没有」的第一嫌疑人是**端口漂移**（2026-10-31 实锤：
        // DSH 桌面版 9 分钟内换了 5 次端口）。这类故障重铸凭据毫无用处——
        // 凭据是好的，地址是死的。所以第一次空流就立刻对齐端口，
        // 对齐成功后下一轮直接连上新地址，不用等 2/8 次的退避。
        if (failureStreak === 1) {
          try {
            if (await resyncDshBaseUrl()) {
              retryMs = 1500; // 端口刚换，立刻重连，别让会话干等 30 秒
            }
          } catch (error) {
            log(`[mux] 空流后端口对齐失败：${error?.message ?? error}`);
          }
        }
        // 端口没问题却仍然一帧不给，才轮到「凭据失效」这条线索：
        // DSH 重启/升级会重新生成 Cookie 签名密钥，而桥接内存里那份旧签名还在
        // 有效期内，会一直被拒。invalidateAuth 会丢掉缓存 cookie 并重探密钥。
        // 只在第 2 / 8 次空流时各做一次：避免每次重连都读盘，也避免掩盖真正的协议不匹配。
        if (failureStreak === 2 || failureStreak === 8) {
          try {
            scope.api.invalidateAuth();
            log(`[mux] 连续 ${failureStreak} 次空流，已丢弃旧凭据并重新探查签名密钥（下一轮重连生效）`);
          } catch (error) {
            log(`[mux] 重铸凭据失败：${error?.message ?? error}`);
          }
        }
        if (failureStreak === 3) {
          log('⚠️ 连续多次连上 DSH 事件流后一帧都没收到就断开：多半是 DSH 侧事件流协议/版本不匹配'
            + '（可在 DSH 里核对版本，或查看 issue #34）。已改为指数退避重连，不再每 3 秒刷屏。');
        }
      }
      await scope.sleep(retryMs);
    }
  }
    scope.pumpMux = pumpMux;

  // QQ 侧（OneBot WebSocket 客户端）
  // 提供商抽象：默认 snowluma（行为不变）；generic 走标准 OneBot v11（NapCat / LLOneBot）。
  // 仅在 generic 时把 cfg.onebot 镜像进 cfg.snowluma：下游 15+ 处 HTTP 端点与自愈逻辑
  // 全都读 cfg.snowluma.*，这样无需逐处改动即可整体切换到 generic 提供商（dormant 直到切换）。
  if (resolveProvider(scope.cfg) === 'generic' && scope.cfg.onebot) {
    scope.cfg.snowluma = {
      ...scope.cfg.snowluma,
      wsUrl: scope.cfg.onebot.wsUrl || scope.cfg.snowluma.wsUrl,
      httpUrl: scope.cfg.onebot.httpUrl || scope.cfg.snowluma.httpUrl,
      accessToken: scope.cfg.onebot.accessToken || scope.cfg.snowluma.accessToken
    };
  }
  scope.bot = createOneBotClient({ cfg: scope.cfg });

  scope.bot.onPrivateMessage(async (event) => {
    // 统一按字符串比较：网关可能把 id 序列化成 number/string 混用，
    // 用 `===` 漏掉自己发的消息会进入正常处理（reserved2 下 AI 会回答自己 / chat 下可能回复循环）。
    if (String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;
    try { await handleIncoming('private', event.user_id, event, scope.cfg); } catch (error) { log('处理私聊消息出错:', error?.message ?? error); }
  });
  scope.bot.onGroupMessage(async (event) => {
    if (String(event?.sender?.user_id ?? '') === String(event?.self_id ?? '')
      || String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;
    try { await handleIncoming('group', event.group_id, event, scope.cfg); } catch (error) { log('处理群消息出错:', error?.message ?? error); }
  });
  scope.bot.onNotice('notify', async (event) => {
    try { await handlePokeNotice(event); } catch (error) { log('处理拍一拍事件出错:', error?.message ?? error); }
  });

  // ── 撤回留档（2026-11-18）───────────────────────────────────────────────
  // OneBot v11 的 group_recall / friend_recall。桥接原本完全不订阅这两类事件，
  // 所以「防撤回」本质是新功能，不是装补丁。这里只在本地落一份，不做自动回复、不外发；
  // 原文能不能拿到取决于缓冲里是否还留着那条（查不到就记 found=false，不伪造）。
  const archiveRecallEvent = createArchiveRecallEvent({ STATE_DIR: scope.STATE_DIR, appendRecallArchive: appendRecallArchive, log: log, social: scope.social, socialV2: scope.socialV2, truncateText: truncateText });
  scope.bot.onNotice('group_recall', (event) => {
    try { archiveRecallEvent('group', event); } catch (error) { log('撤回留档出错:', error?.message ?? error); }
  });
  scope.bot.onNotice('friend_recall', (event) => {
    try { archiveRecallEvent('private', event); } catch (error) { log('撤回留档出错:', error?.message ?? error); }
  });

  // ── 上游健康：任何事件包都算「SnowLuma 还活着」，心跳还额外带接收链路健康度 ──
  // 用 onEvent 挂一个**旁路**订阅（不影响主链路）：
  //   · 任意事件包 → 记账（证明 SnowLuma 进程 + WS 链路还在）；
  //   · `meta_event/heartbeat` → 读载荷里的 `status.good`。**这是主信号**：
  //     SnowLuma 每 30 秒无条件发一次心跳，而 good = online && receiveHealthy 是它对
  //     「QQ → hook → 我」这条接收链路的自评（实测核对过 1.14.9 运行时源码）。
  //     免费、及时，且**不依赖较新的运行时**。
  // 注册失败不影响主链路（不同 SDK 版本的订阅方法可能不同），所以整体包在 try 里。
  try {
    scope.bot.onEvent((event) => {
      const post = event?.post_type;
      scope.noteUpstreamPacket(post
        ? `${post}${event.notice_type ? `/${event.notice_type}` : ''}${event.meta_event_type ? `/${event.meta_event_type}` : ''}${event.message_type ? `/${event.message_type}` : ''}`
        : 'event');
      if (post === 'meta_event' && event?.meta_event_type === 'heartbeat') {
        // status 未在 SDK 类型里声明（OneBotMetaEvent 只声明 meta_event_type），
        // 但 OneBotBaseEvent 是 JsonObject，读取合法。
        scope.noteReceiveHealth(event.status?.good, 'heartbeat');
        if (typeof event.status?.online === 'boolean') scope.snowlumaHealth.accountOnline = event.status.online;
        scope.reportSnowlumaHealth();
      }
    });
  } catch (error) {
    log(`（上游事件旁路订阅不可用，健康检测退化：${error?.message ?? error}）`);
  }

  // SnowLuma 1.14.17 起新增 bot_status（账号会话边沿）。老运行时不会发这个事件，
  // 所以它只是加分项：收到就记下来，收不到不影响其它判断。
  try {
    scope.bot.onBotStatus((event) => {
      scope.noteUpstreamPacket('notice/bot_status');
      const sub = String(event?.sub_type ?? '');
      scope.snowlumaHealth.accountOnline = sub === 'online';
      if (sub === 'offline') {
        log('⚠️ SnowLuma 报告 QQ 账号会话已离线（bot_status: offline）—— QQ 侧掉线或被顶号，'
          + '在重新登录之前群里不会有任何消息进来。');
      } else if (sub === 'online') {
        log('SnowLuma 报告 QQ 账号会话已上线（bot_status: online）');
        // 补历史只挂在这个边沿，**不挂在 ws 'open' 上**：
        // 'open' 只说明和 SnowLuma 的 WebSocket 通了，那一刻 QQ 账号可能还没登录，
        // 历史接口会失败并占掉 60 秒节流窗口，反而让真正的上线边沿被挡在门外。
        // 老版 SnowLuma 不发 bot_status → 不补历史，等同现状，不是故障。
        void scope.catchUpLostHistory('上线');
      }
    });
  } catch (error) {
    log(`（bot_status 订阅不可用（SnowLuma 运行时较旧？）：${error?.message ?? error}）`);
  }

  scope.bot.on('open', () => {
    // 用实际连接地址（自愈后可能与 config 里的初值不同，别打印过期的那个）
    const connectedUrl = scope.bot.url ?? scope.cfg.snowluma.wsUrl;
    scope.snowlumaHealth.connected = true;
    log(`SnowLuma 已连接：${connectedUrl}`);
    // 「已连接」只说明与 SnowLuma 的 WebSocket 通了，**不说明 QQ 侧收得到消息** ——
    // 这个区别见 startSnowlumaWatch 的说明。这里顺手把上游健康快照刷一次。
    void scope.pollSnowlumaStatus();
    // 读取机器人昵称（用于社交模式"被提到"识别）；重连后也会刷新
    scope.bot.getLoginInfo().then((login) => {
      if (login?.nickname) {
        scope.selfNickname = String(login.nickname).toLowerCase();
        scope.selfDisplayName = String(login.nickname).trim();
        log(`机器人昵称: ${login.nickname}`);
      }
      if (login?.user_id != null) scope.selfUserId = String(login.user_id);
    }).catch(() => {});
    // 连接成功后顺手确认一下 token 是否已跟当前账号对齐；不一致就写回 config.json，
    // 让 MCP 工具（另一个进程）也能拿到正确的 token。
    void syncTokenToFile();
  });

  /**
   * SnowLuma 恢复连接时自愈 accessToken。
   *
   * 为什么需要：SnowLuma 的 OneBot 配置按账号分文件（config/onebot_<QQ号>.json），
   * 每个账号 token 不同。换账号登录后，config.json 里的旧 token 会 401/连不上，
   * 而 SDK 的重连会一直用**构造时**那个 token 无限重试 —— 表现为"桥接活着但收发全废"。
   * 这里在每次重连失败时重新发现当前账号的 token 并热更新，随后自愈。
   */
  /**
   * 应用自愈结果：**HTTP token 与 WS token 是两个不同的值**。
   *   - cfg.snowluma.accessToken → HTTP 调用（发语音、fetch_ptt_text、get_msg 等）与写回 config.json
   *   - bot.accessToken          → WebSocket 连接（桥接的主链路，端口 3001）
   * 只修其中一个的话，桥接仍会以 1006 反复重连（实测踩过）。
   */
  // 函数体已搬到 src/bridge-apply-healed-tokens.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let applyHealedTokensImpl = null;
  async function applyHealedTokens(...args) {
    if (!applyHealedTokensImpl) applyHealedTokensImpl = createApplyHealedTokens({ log: log, resolveProvider: resolveProvider, persistSnowLumaEndpoint: persistSnowLumaEndpoint, path: path, cfg: scope.cfg, bot: scope.bot , ROOT: scope.ROOT});
    return applyHealedTokensImpl(...args);
  }

  /** 只写文件、不动物件（连接已成功时用）。 */
  // 函数体已搬到 src/bridge-sync-token-to-file.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let syncTokenToFileImpl = null;
  async function syncTokenToFile(...args) {
    if (!syncTokenToFileImpl) syncTokenToFileImpl = createSyncTokenToFile({ resolveProvider: resolveProvider, persistToken: persistToken, path: path, log: log, cfg: scope.cfg , ROOT: scope.ROOT});
    return syncTokenToFileImpl(...args);
  }

  let tokenHealAt = 0;
  // 函数体已搬到 src/bridge-heal-token-if-stale.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let healTokenIfStaleImpl = null;
  async function healTokenIfStale(...args) {
    if (!healTokenIfStaleImpl) healTokenIfStaleImpl = createHealTokenIfStale({ resolveOneBotAuth: resolveOneBotAuth, log: log, applyHealedTokens, cfg: scope.cfg, getTokenHealAt: () => tokenHealAt, setTokenHealAt: (v) => { tokenHealAt = v; }});
    return healTokenIfStaleImpl(...args);
  }

  scope.bot.on('close', (info) => {
    scope.snowlumaHealth.connected = false;
    log(`SnowLuma 连接断开（code=${info?.code ?? '?'}），重连中…`);
    // 连不上时最常见的原因就是换了 QQ 账号 → token 变了；顺手自愈。
    // 注意 1006 在**每次启动**都可能出现一次：HTTP token 与 WS token 是两个不同的值，
    // config.json 里存的是前者，WS 需要用自愈发现的那个（详见 bot.connect() 处的说明）。
    void healTokenIfStale(`close code=${info?.code ?? '?'}`);
  });
  scope.bot.on('error', (error) => {
    // SDK 在 WS 升级被拒（401 / 建连失败）时可能**只 emit error、不 emit close**，
    // 于是挂在 close 上的 token 自愈永远不会触发 —— 表现为「桥接活着但收发全废」，
    // 用户只能靠手工改 token 绕过去（issue #19）。这里同样尝试一次（内部有 10s 节流）。
    const detail = error && typeof error === 'object'
      ? [error.code, error.message, error.reason, error.type].filter(Boolean).join(' | ') || JSON.stringify(error)
      : String(error ?? '');
    log(`SnowLuma 错误：${detail || '(无详情)'}`);
    void healTokenIfStale(`error ${detail}`.trim().slice(0, 200));
  });

  // SnowLuma 尚未就绪时不阻塞桥接启动：SDK 自带后台重连，DSH 侧照常连接。
  scope.bot.connect().catch((error) => {
    // 说明为什么"第一次连不上"在这里几乎是**必然**的，避免用户把它当成故障：
    // SnowLuma 的 **HTTP token（默认 3000）与 WS token（默认 3001）是两个不同的值**
    // （实测：同一个账号，两者不同；config.json 只能存一个，存的是 HTTP 那个）。
    // 所以 WS 首次连接通常会被拒 → close(1006) → 触发 token 自愈（重新发现 WS token）
    // → 重连成功后才是「SnowLuma 已连接」。若 homeDir 没配/被移动/读不到 SnowLuma 的
    // config/onebot_.json，自愈就无从下手，这时才会一直连不上 —— 那种情况请查
    // 日志里的「token 自愈失败」与 config.json 的 snowluma.homeDir。
    log(`SnowLuma 首次连接未成功（将在后台自动重连并尝试自愈 WS token）: ${error?.message ?? error}`);
  });
  log('桥接已启动。按 Ctrl+C 退出。');
  // 由常驻的桥接来拉起看门狗：外部 shell spawn 的守护会被工具会话回收（见 ensureWatchdog 注释）。
  scope.ensureWatchdog();
  // 预热表情库：启动时同步一次 QQ 收藏表情，失败不阻塞（AI 首次调用工具时还会再试）。
  if (scope.cfg.socialV2?.sticker?.enabled !== false) {
    scope.syncStickerLibrary(true).catch((error) => log('启动预热表情库失败:', error?.message ?? error));
  }
  // 魔搭视觉档冷启动预热：后台跑，不阻塞启动；没配 modelscope 视觉档时直接空转返回。
  void scope.warmModelScopeVision();
  scope.startDshWatch();
  scope.startSnowlumaWatch();
  scope.startTraeKeepalive();
  scope.startConsoleServer();
  scope.startDiaryInbox();
  scope.startDiaryNightWake();
  scope.startLifeConsolidation();
  try {
    const pruned = pruneChatDays(scope.cfg.socialV2?.dayArchive?.retentionDays || 30);
    if (pruned) log(`[chat-day] 清掉 ${pruned} 个过期日档（保留 ${scope.cfg.socialV2?.dayArchive?.retentionDays || 30} 天）`);
  } catch { /* 清理失败不影响启动 */ }

  // ── 早安心跳（2026-10-26）：开机即心跳 ────────────────────────────────────
  //
  // 老大的电脑不常开，"每天 9 点定时"在这种机器上是定时失败器——到点机器关着，
  // 错过就是错过。改成事件驱动：桥随 boot-all.bat 开机自启 → 启动 3 分钟后
  // （给 DSH 约 85 秒的端口上线留余量）检查今天的心跳跑过没有；没跑且当前在
  // 8:00~23:00，就给老大私聊排一次 morningRitual 唤醒。
  //
  // 设计口径：
  // · 先写状态再触发——桥接万一在唤醒前崩了，宁可这天不问安，也不重启后连问两次；
  // · 电脑关着错过了不补跑：她"睡过去了"才是对的，半夜开机补早安反而像机器；
  // · 优先级 15（全场最低）：开机期间老大真发来消息，真实唤醒照常走，心跳被合并掉。
  scope.RITUAL_FILE = path.join(scope.STATE_DIR, 'ritual.json');
  // 函数体已搬到 src/bridge-maybe-schedule-morning-ritual.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.maybeScheduleMorningRitualImpl = null;

  return false;
}
