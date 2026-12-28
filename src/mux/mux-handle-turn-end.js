import fs from 'node:fs';
import path from 'node:path';
import { createMuxTurnEndCompleted } from './mux-turn-end-completed.js';
import { extractTextSend, isOnlyTextToolCalls, looksLikeTextToolCall } from '../text/text-tool-call-salvage.js';
import { sentMsSinceTurnStart } from './turn-latency-sent-ms.js';
import { tryBlindSalvage } from './mux-blind-salvage.js';
// 段落搬出：createMuxHandleTurnEnd（原 src/bridge.js L14361~L15219，共 859 行）
// 整段顺序逻辑原样搬出，块外闭包依赖全部显式注入；行为不变。
export function createMuxHandleTurnEnd(deps) {
  // 本进程启动时刻：耗时账本要用它把「跨重启的回合」标出来。
  // 桥接重连时会从 in-flight 快照恢复在途回合的起点（bridge-rebuild-in-flight-collector.js L70），
  // 于是 endMs 里会混进整段重启中断时间——实测 21:35:11 起的那个回合跨了 21:38:07 重启，
  // endMs 记成 402 秒，远不是真实处理耗时。加标记，统计时排除即可，不改回合同步逻辑。
  const BOOT_AT = Date.now();
  let createMuxTurnEndCompletedImpl = null;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const describeHits = deps.describeHits;
  const SILENT_MARKER = deps.SILENT_MARKER;
  const CLOSE_TOOL_RE = deps.CLOSE_TOOL_RE;
  const LOOK_ONLY_TOOL_RE = deps.LOOK_ONLY_TOOL_RE;
  const SENSITIVE_RE = deps.SENSITIVE_RE;
  const SILENT_TURN_TIMEOUT_MS = deps.SILENT_TURN_TIMEOUT_MS;
  const STATE_DIR = deps.STATE_DIR;
  // turn-latency.jsonl 滚动（审查建议 75affd8）：每轮一行、无上限会一直长。
  // 只留最近约 5MB，超了改名为 .old 重开；每写 1000 行才 stat 一次，不在热路径上做多余 IO。
  let turnLatencyWrites = 0;
  const rotateTurnLatencyIfNeeded = () => {
    if (++turnLatencyWrites % 1000 !== 0) return;
    const file = path.join(STATE_DIR, 'turn-latency.jsonl');
    try {
      if (fs.statSync(file).size <= 5 * 1024 * 1024) return;
      const old = path.join(STATE_DIR, 'turn-latency.old.jsonl');
      try { fs.rmSync(old, { force: true }); } catch { /* 旧的删不掉就覆盖不了，本轮先不动 */ }
      fs.renameSync(file, old);
      log('[turn-latency] 账本超过 5MB，已滚动为 turn-latency.old.jsonl');
    } catch { /* 文件不存在或权限问题：不影响回合收尾 */ }
  };
  const acknowledgeMessagesV2 = deps.acknowledgeMessagesV2;
  const addPendingWakeKey = deps.addPendingWakeKey;
  const advanceModelChain = deps.advanceModelChain;
  const allFailStreak = deps.allFailStreak;
  const appendActivity = deps.appendActivity;
  const armPendingWakeLease = deps.armPendingWakeLease;
  const buildNoSendRetryPrompt = deps.buildNoSendRetryPrompt;
  // buildWakeReminderPromptV2 于 2026-12-25 停用：唤醒条件提醒回合已删（见文件下方「未设唤醒条件」分支）。
  const cfg = deps.cfg;
  const clampKindCeiling = deps.clampKindCeiling;
  const classifyInternalMonologue = deps.classifyInternalMonologue;
  const clearPendingWakeDrainV2 = deps.clearPendingWakeDrainV2;
  const clearThrottleStreak = deps.clearThrottleStreak;
  const collectors = deps.collectors;
  const currentContextTokens = deps.currentContextTokens;
  const currentMode = deps.currentMode;
  const defaultWakeConfigV2 = deps.defaultWakeConfigV2;
  const deliverPrompt = deps.deliverPrompt;
  const detectNonReply = deps.detectNonReply;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const emptyTurnRetryCount = deps.emptyTurnRetryCount;
  const emptyTurnStreak = deps.emptyTurnStreak;
  const ensureChatModel = deps.ensureChatModel;
  const ensureWakeableV2 = deps.ensureWakeableV2;
  const getSocialV2State = deps.getSocialV2State;
  const handleModelFailure = deps.handleModelFailure;
  const intelligentIntegration = deps.intelligentIntegration;
  const isAccountGatedTier = deps.isAccountGatedTier;
  const isCapacityErrorMsg = deps.isCapacityErrorMsg;
  const isCurrentSession = deps.isCurrentSession;
  const isModelRouteErrorMsg = deps.isModelRouteErrorMsg;
  const isNetworkErrorMsg = deps.isNetworkErrorMsg;
  const isPromptOverflowError = deps.isPromptOverflowError;
  const isSilentMarker = deps.isSilentMarker;
  const isSocialEnabled = deps.isSocialEnabled;
  const isUpstreamConnFailure = deps.isUpstreamConnFailure;
  const isUpstreamSoftFailMsg = deps.isUpstreamSoftFailMsg;
  const lastSendSucceeded = deps.lastSendSucceeded;
  const log = deps.log;
  const logThrottled = deps.logThrottled;
  const looksLikeChatReply = deps.looksLikeChatReply;
  const markReadCalledKeys = deps.markReadCalledKeys;
  const maybeAutoReflect = deps.maybeAutoReflect;
  const maybeRestoreModelChain = deps.maybeRestoreModelChain;
  const mdToPlain = deps.mdToPlain;
  const modelChainCapFails = deps.modelChainCapFails;
  const modelChainCursor = deps.modelChainCursor;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const notifyOwnerOutboundBlocked = deps.notifyOwnerOutboundBlocked;
  const outboundOptions = deps.outboundOptions;
  const overflowAftershock = deps.overflowAftershock;
  const pendingIntentToolCalls = deps.pendingIntentToolCalls;
  const pendingSendToolCalls = deps.pendingSendToolCalls;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const pickBiggerWindowTier = deps.pickBiggerWindowTier;
  const planSocialTimeline = deps.planSocialTimeline;
  const preprocessPaths = deps.preprocessPaths;
  const promptOverflowAscendAt = deps.promptOverflowAscendAt;
  const promptOverflowStreak = deps.promptOverflowStreak;
  const recoverPromptOverflow = deps.recoverPromptOverflow;
  const recoverSwitchCompactionFailure = deps.recoverSwitchCompactionFailure;
  const replayPendingWakeReasonsV2 = deps.replayPendingWakeReasonsV2;
  const resolveSessionModel = deps.resolveSessionModel;
  const restoredDeliveredTurns = deps.restoredDeliveredTurns;
  const rollbackReadStateIfNoReplyV2 = deps.rollbackReadStateIfNoReplyV2;
  const salvageEnabled = deps.salvageEnabled;
  const sanitizeOutbound = deps.sanitizeOutbound;
  const sanitizeOutgoingBubbles = deps.sanitizeOutgoingBubbles;
  const saveModelChainState = deps.saveModelChainState;
  const saveSocialV2State = deps.saveSocialV2State;
  const scheduleCapacityRetry = deps.scheduleCapacityRetry;
  const scheduleSleepReflect = deps.scheduleSleepReflect;
  const aiSent = deps.aiSent;
  const sendBurstToQQ = deps.sendBurstToQQ;
  const sendToQQ = deps.sendToQQ;
  const sendToolSucceededSessions = deps.sendToolSucceededSessions;
  const shouldAuditKey = deps.shouldAuditKey;
  const shouldBlockSilentReply = deps.shouldBlockSilentReply;
  const sleep = deps.sleep;
  const social = deps.social;
  const socialState = deps.socialState;
  const splitChatBubbles = deps.splitChatBubbles;
  const stripDispatchNarration = deps.stripDispatchNarration;
  const stripStageDirections = deps.stripStageDirections;
  const stripUnknownFaceTags = deps.stripUnknownFaceTags;
  const tierQuotaStrikes = deps.tierQuotaStrikes;
  const toolCallNames = deps.toolCallNames;
  const turnDeliveredSeqs = deps.turnDeliveredSeqs;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const turnToolIntentNames = deps.turnToolIntentNames;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const voidedTurnSessions = deps.voidedTurnSessions;
  const wakeConfigMissCount = deps.wakeConfigMissCount;
  const wakeConfigUpdatedKeys = deps.wakeConfigUpdatedKeys;

  return async function muxHandleTurnEnd({ frame, key, ended }) {
              // ── 回合作废闸门（2026-11-10 追本溯源）────────────────────────────
              // 工具面掉线 / 会话在回合中途被换掉时，这个回合的正文不是「要说给对方的话」，
              // 而是模型在报告「发不出去」。旧逻辑把它当成普通的「零工具回合」去补救：
              // 兜底转发（独白外泄）→ 纠偏重投（重复回）→ 补确认已读（水位错位）
              // → 唤醒增殖（积压、恢复后回复错位）。四个动作同源，这里一次性作废。
              // 注意 isCurrentSession 只在该帧**进入时**判过一次；换本子的 setTimeout(0)
              // 会在兜底转发的 await sendToQQ 让出事件循环时插进来，故此处必须复判。
              const turnVoided = voidedTurnSessions.delete(frame.sessionId)
                || !isCurrentSession(key, frame.sessionId);
              // 「模型这回合有没有通过工具表达意图」——按 sessionId 归属，不受换本子影响。
              // turnAnyTool：调过任何 QQ 工具 ⇒ 工具面正常且有意图，正文默认内部独白，桥不代发。
              // turnClosedByTool：调过 mark_read / set_wake_config ⇒ 明确说「收尾了」，
              // 连 emptyTurn 纠偏重投和补确认已读都不能再做（否则就是重复回 / 水位错位）。
              const turnTools = turnToolIntentNames.get(frame.sessionId) ?? new Set();
              const turnAnyTool = turnTools.size > 0;
              const turnClosedByTool = [...turnTools].some((n) => CLOSE_TOOL_RE.test(n));
              // 2026-11-15（老大报「私聊有一些话没发出去」）：mark_read 只是「看过了」，
              // 不是「说完了」。整轮只调了 mark_read / 查询类工具 ⇒ 一个字都没发出去，
              // 正文里那段答案必须走纠偏重投，不能当显式静默吞掉。
              const turnOnlyLooked = turnAnyTool && [...turnTools].every((n) => LOOK_ONLY_TOOL_RE.test(n));
              if (turnAnyTool && !sendToolSucceededSessions.has(frame.sessionId)) {
                log(`[reserved2] ${key} 本回合已调 QQ 工具 [${[...turnTools].join(', ')}]${turnClosedByTool ? '（含收尾类）' : ''} → 正文按内部独白处理，桥不代发${turnOnlyLooked ? '；本轮只看没发，交纠偏重投' : (turnClosedByTool ? '、不纠偏重投' : '')}`);
              }
              if (turnVoided) {
                log(`[reserved2] ${key} 回合作废（工具面掉线/会话已退役）：跳过正文兜底转发、纠偏重投、补确认已读与唤醒增殖`);
                // 2026-12-04 修「反复回」（21:36:03 / 21:37:57 两遍「看不到」）：
                // 作废有两类，不能一刀切——
                //   ① 工具面掉线发生在**消息已成功发出之后**（现场：先 send_message 成功，
                //      随后 get_recent_messages 撞令牌失效）：消息对方已收到，却没推进水位，
                //      下一轮 replyCheck 把同批 seq2542 再捞一次 → 同一件事回两遍。
                //   ② 消息还没发出去就作废：必须留着未读，交给工具恢复后的正常回合去回，
                //      否则就是「已读不回 / 吞消息」。
                // 判据用 sendToolSucceededSessions（本回合有 send 类工具成功返回），窄且已现成；
                // 只对已投递的 seq 推进水位，不动其它未读。
                if (turnVoided && sendToolSucceededSessions.has(frame.sessionId) && turnDeliveredSeqs.has(key)) {
                  const deliveredVoid = turnDeliveredSeqs.get(key);
                  const maxDeliveredVoid = deliveredVoid && deliveredVoid.size ? Math.max(...deliveredVoid) : 0;
                  const stVoidAck = getSocialV2State(key);
                  if (maxDeliveredVoid > 0 && stVoidAck) {
                    const clearedVoid = acknowledgeMessagesV2(stVoidAck, maxDeliveredVoid);
                    if (clearedVoid > 0) {
                      saveSocialV2State();
                      log(`[reserved2] ${key} 作废回合已发出消息，补确认已读至 seq${maxDeliveredVoid}（清 ${clearedVoid} 条，防同批二次唤醒）`);
                    }
                  }
                }
                // 作废不等于丢状态：本回合已投递的 seq 记账要清掉，避免污染下一回合；
                // 没发出去的消息仍留在未读里（上面只确认了「已发出」的那批）。
                turnDeliveredSeqs.delete(key);
                emptyTurnRetryCount.delete(key);
                // 作废是基础设施故障，不该算「AI 连续无行动」而把唤醒配置重置掉。
                const stVoid = getSocialV2State(key);
                if (stVoid?.wakeConfig) { stVoid.wakeConfig.noActionCount = 0; saveSocialV2State(); }
              }
              // reserved2 无行动兜底：普通唤醒回合若既没发消息、也没 mark_read / set_wake_config，
              // 则累计 noActionCount；达到阈值后自动重置 WakeConfig，避免 AI 卡死。
              const silentQueueNow = social.silentTurns.get(frame.sessionId) ?? [];
              const isSilentTurn = silentQueueNow.length > 0;
              // 网络层失败（provider network_error 等上游抽风）与「作废」同级：是基础设施故障，
              // 不是 AI 选择不说话，不能算「连续没开口」去放大环境唤醒冷却、把群聊闷住。
              const turnFailedNetwork = ended?.reason?.kind === 'error'
                && (isNetworkErrorMsg(ended?.reason?.error?.message ?? '') || isUpstreamSoftFailMsg(ended?.reason?.error?.message ?? ''));
              // 作废回合是基础设施故障，不计「AI 无行动」，否则会把她自己设的唤醒配置重置掉。
              if (currentMode === 'reserved2' && key && !isSilentTurn && !turnVoided && !turnFailedNetwork) {
                const st = getSocialV2State(key);
                const turnStart = v2TurnStartAt.get(frame.sessionId) ?? 0;
                const sendToolHit = sendToolSucceededSessions.has(frame.sessionId);
                // turn/start 丢了（重连后由快照补发的回合）就无从判断「这一轮有没有行动」：
                // 此时记 miss 会冤枉 AI，连续 3 次就把 AI 自己设的唤醒配置重置成默认值。
                if (turnStart > 0 || sendToolHit) {
                  const actionTaken = sendToolHit || (turnStart > 0 && st.lastActionAt >= turnStart);
                  if (actionTaken) {
                    st.wakeConfig.noActionCount = 0;
                  } else {
                    st.wakeConfig.noActionCount = (st.wakeConfig.noActionCount || 0) + 1;
                    const limit = Number(cfg.socialV2?.wake?.noActionLimit) || 3;
                    if (st.wakeConfig.noActionCount >= limit) {
                      log(`[reserved2] ${key} 连续 ${st.wakeConfig.noActionCount} 次唤醒无行动，重置唤醒配置`);
                      st.wakeConfig = defaultWakeConfigV2();
                      st.bootstrapSent = true;
                      st.wakeConfig.noActionCount = 0;
                    }
                  }
                  // 连续沉默计数：环境唤醒冷却的放大因子（见 src/wake-cooldown.js）。
                  // 与 noActionCount 刻意不同：mark_read 会被算作「有行动」，所以 noAction 永远是 0；
                  // 但只要这轮**没真的发出消息**，钱就白花了 —— 这时才该拉长环境唤醒的冷却。
                  if (sendToolHit) {
                    st.silentWakeStreak = 0;
                  } else {
                    st.silentWakeStreak = Math.min(8, (Number(st.silentWakeStreak) || 0) + 1);
                  }
                  saveSocialV2State();
                } else {
                  log(`[reserved2] ${key} 回合结束但缺少 turn/start（重连补发），跳过无行动计数`);
                }
              }
              // 回执兜底（#151）要用本回合起点，必须在下面 delete 之前取。
              const turnStartAt = v2TurnStartAt.get(frame.sessionId) ?? 0;
              v2TurnStartAt.delete(frame.sessionId);
              collectors.delete(frame.sessionId);
              turnLeaseNoted.delete(frame.sessionId);
              // 每轮耗时账本（只记不判）：这里是全仓唯一一处「回合起点 → 回合结束」都要经过的落点。
              // 在此之前 state 里没有任何每轮耗时记录（state/turn-starts.json 恒为 0 字节），
              // 所以「小吉慢在哪一段」一直只能靠日志和注入量猜。
              // endMs = 回合开始到回合收尾的墙钟耗时；sentMs = 回合开始到消息真发出去（aiSent 账本）。
              try {
                if (turnStartAt > 0) {
                  const endedAt = Date.now();
                  const sentAt = Number(aiSent?.lastSentAt?.(key) || 0);
                  // 2026-12-26 修（审查建议 75affd8）：sentAt 是「该 key 最后一次成功发送」的时间戳，
                  // 上一轮发过、本轮一个字没说时它仍然有值，而它早于 turnStartAt —— 直接相减会写出负数，
                  // 看账的人会误读成「消息在本回合开始前就发了」。口径搬进 turn-latency-sent-ms.js，
                  // 由 scripts/test-turn-latency-sentms.mjs 守着（区间外一律 null，绝不写负数）。
                  rotateTurnLatencyIfNeeded();
                  fs.appendFileSync(path.join(STATE_DIR, 'turn-latency.jsonl'),
                    // crossBoot：回合起点早于本进程启动（重连快照恢复的在途回合），这类行含整段重启中断时间，
                    // 统计中位数/分位时必须排除，否则会把「重启那几分钟」算成小吉的处理耗时。
                    JSON.stringify({ at: endedAt, key, start: turnStartAt, endMs: endedAt - turnStartAt, sentMs: sentMsSinceTurnStart(sentAt, turnStartAt), kind: ended?.reason?.kind || '', crossBoot: turnStartAt < BOOT_AT }) + '\n');
                }
              } catch (e) {
                // 账本写不进（磁盘满/权限）只记一行，不能影响回合收尾。
                log(`[turn-latency] 写账本失败：${e?.message || e}`);
              }
              // 重连恢复的在途回合：断线前已经开过口 → 按「已回复」收尾（不纠偏重投）。
              // 只对这一轮（turn 号）生效，消费后即删。
              const restoredSpoke = restoredDeliveredTurns.delete(`${frame.sessionId}:${ended?.turn ?? ''}`);
              // 回执兜底（#151）：工具 result 事件可能丢失（孤儿 call），但消息真出站了。
              // 以桥接发出指纹账本 aiSent 为准：本回合起点之后该 key 有成功记录 → 已开口，
              // 不再走零发送判定（回滚已读/重投/记无行动）。起点缺失（重连补发）不兜底，保持原行为。
              const aiSpokeThisTurn = turnStartAt > 0 && Number(aiSent?.lastSentAt?.(key) || 0) >= turnStartAt;
              const sendToolSucceeded = sendToolSucceededSessions.has(frame.sessionId) || restoredSpoke || aiSpokeThisTurn;
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              toolCallNames.delete(frame.sessionId);
              turnToolIntentNames.delete(frame.sessionId);
              pendingIntentToolCalls.delete(frame.sessionId);
              // ── 策略经验自动反刍（2026-11-27）──────────────────────────────
              // 只在这轮**真的把话发出去了**且回合未作废时触发：没开口的回合没有
              // 「做法」可复盘。后台跑，不 await、不占她的回合；冷却/日上限/价值判定
              // 全在 experience-autoreflect.js 里，任何失败都静默降级。
              try {
                if (!turnVoided && sendToolSucceeded) {
                  const stReflect = getSocialV2State(key);
                  void maybeAutoReflect({
                    stateDir: STATE_DIR,
                    cfg,
                    key,
                    recent: Array.isArray(stReflect?.recentMessages) ? stReflect.recentMessages : [],
                    log
                  });
                }
              } catch { /* 反刍失败绝不影响回合计尾 */ }
              // ── 睡眠期后台反刍调度（2026-12-05）──────────────────────────
              // 每轮回合计尾重排定时器：真正安静够久才开跑，期间有新消息就重置。
              // 不 await、不建 cron；定时器 unref，不阻止进程退出。
              try {
                scheduleSleepReflect({ cfg, key, log });
              } catch { /* 调度失败绝不影响回合计尾 */ }
              // 标记本次 turn 是否为“活跃超时退场”发言（用于准确回到观望，避免把旧回复误判为退场）
              const isFarewell = social.exitingSessions.has(frame.sessionId);
              if (isFarewell) social.exitingSessions.delete(frame.sessionId);
              // 摘要投喂触发的 turn：回复静默（不发送到 QQ）。
              // 用 FIFO 时间戳队列 + 超时回收，避免计数残留吞掉后续正常回复。
              const silentQueue = social.silentTurns.get(frame.sessionId) ?? [];
              const silentNow = Date.now();
              while (silentQueue.length && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS) silentQueue.shift();
              if (silentQueue.length > 0) {
                silentQueue.shift();
                if (silentQueue.length > 0) social.silentTurns.set(frame.sessionId, silentQueue);
                else social.silentTurns.delete(frame.sessionId);
                // 2026-11-04 修「静默回合失败不换档」：
                // 控制台后台提醒 / 摘要投喂这类静默回合出错时，旧代码在这里直接 continue，
                // 永远走不到下面的 `reason.kind === 'error'` 分支 —— 于是既不归因也不换档：
                // 撞了 1302 / 429 的那一档会被后续静默回合一遍遍重新拿起来撞（日志 23:43
                // 同一档白撞 5 次，靠人工干预才停），而静默回合本来没有 QQ 输出，
                // 出错时唯一有意义的动作就是「把这一档降下去 + 排一次重试」。
                if (ended.reason.kind === 'error') {
                  const silentErrMsg = ended.reason.error?.message ?? '未知错误';
                  const silentSafeMsg = shouldAuditKey(key) && SENSITIVE_RE.test(silentErrMsg)
                    ? '（含敏感信息，已隐藏）'
                    : String(silentErrMsg).slice(0, 300);
                  log(`⚠️ 静默回合出错 (${key})：${silentSafeMsg}`);
                  if (isPromptOverflowError(silentErrMsg)) {
                    recoverPromptOverflow(key);
                  } else if (isCapacityErrorMsg(silentErrMsg) || isModelRouteErrorMsg(silentErrMsg)) {
                    const { switched, waitMs: silentWaitMs } = handleModelFailure(key, silentErrMsg, frame.sessionId);
                    const seconds = scheduleCapacityRetry(key, silentWaitMs || 0);
                    logThrottled(`silent-fail:${key}`, 60_000,
                      `⚠️ 静默回合模型侧失败 (${key})，${switched ? `已换 ${switched.provider}/${switched.model}` : '同档退避'}，${seconds}s 后重试：${silentSafeMsg.slice(0, 80)}`);
                    appendActivity(`${key} 静默回合失败${switched ? `，换 ${switched.provider}/${switched.model}` : '，同档退避'}`);
                  }
                }
                log(`摘要投喂 turn 结束，静默 (${key})`);
                return;
              }
              // 2026-11-04 二修「大叔私聊一条也没发出去」：先把「这轮到底有没有真回复」判出来，
              // 后面的收尾提醒与补确认已读都复用这个结论。
              // 背景：弱模型（qwen-flash / glm-flash）在超大上下文里会退化成「回声」——把对方
              // 刚发来的话原样吐回来（实测连续 4 轮都是「小吉宝宝(≥3≤)」），或只吐一个
              // `[表情:到达(拿勺子)]` 标注。二代的正文是内部独白、不自动转发，所以「没调
              // qq_send_message」= 一条消息都没发出去；旧逻辑却把它算成已回复 → 未读被自动确认
              // → 那条消息彻底消失，人那边就是「一直不回」。
              const rawTurnText = String(ended.text || '').trim();
              const stTurnPre = getSocialV2State(key);
              const incomingTexts = (stTurnPre?.recentMessages ?? [])
                .filter((m) => m && m.isSelf !== true)
                .slice(-3)
                .map((m) => String(m.plain || m.text || ''));
              const nonReplyInfo = detectNonReply(rawTurnText, incomingTexts);
              if (rawTurnText && nonReplyInfo.nonReply) {
                log(`[reserved2] ${key} 回合输出判定为未回复（${nonReplyInfo.reason}）：「${rawTurnText.slice(0, 16)}」，不推进已读水位`);
              }
              // 2026-11-05 修「hy3 把回复写进正文、不调工具，消息凭空消失」：
              // reserved2 的正文是内部独白、**不走自动转发**（见下方 `currentMode === 'reserved2'`
              // 那个空分支），所以模型只要漏了 qq_send_message，这条回复就彻底没人收到；
              // 更糟的是旧逻辑把它算成「已回复」→ 未读被自动确认 → 连重试的机会都没有。
              // 实测 00:28:46 private:<qq-id> 那轮：hfapi/hy3 输出
              // 「知道啦，反正大叔亲了就不委屈了[[face:憨笑]]」，一个工具都没调，人那边空着。
              // 兜底顺序：正文像人话 → 直接当消息发出去；不像（独白/清单/含工具词）→ 走纠偏重投。
              // 只对 reserved2 兜底：一代（chat/reserved/social）本来就走自动转发，
              // 在那里插一刀会把文本从原来的分条路径抢走，改坏已有行为。
              const replyVerdict = rawTurnText ? looksLikeChatReply(rawTurnText) : { ok: false, reason: '空输出' };
              // 2026-11-05 01:47→01:50 两次修正：
              //   01:47 老大「他给我发不过来消息」→ 放宽成「长文照发」；
              //   01:49 老大「你自己看他给我发的啥」→ 发出去的正是模型的**思考过程**：
              //     「用户发了新消息：1. "真的吗" - 质疑我的回答2. …」
              //     「我需要：1. 承认他的质疑是合理的 2. 但坚持自己的立场 3. …」
              //   所以「像清单/步骤」**不能**当可兜底的理由 —— 那正是思考过程的长相。
              //   只有单纯「过长」才清理后照发（那种通常真是一段长回复）。
              const salvageLong = !replyVerdict.ok && /过长/.test(String(replyVerdict.reason));
              // 2026-11-05 21:15 补第三道闸：01:47 加的「长文照发」豁免把模型的
              // **打草稿 / 思考过程**整段放行了（单行长段，按行摘幕后话的旧闸命中不到）。
              // 实测 21:15:32-34 三条构思文本被直发到老大私聊。命中就别兜底，交纠偏重投。
              // 2026-11-06 补：22:29 那条「收尾了。这窗口没新消息，潜水配置留着…」
              // 是整段后台调度自述，不带打草稿特征，照样被零工具兜底直发了。
              // 两类「不是要说给对方的话」合流，都在进兜底前拦下。
              const draftingKind = classifyInternalMonologue(rawTurnText);
              const drafting = draftingKind !== null;
              // 2026-12-20（老大拍板）：私聊单独打开保底转发。
              // 为什么：她的会话会出现「心里知道要发、手却没动」的回合（正文写着
              // 「qq_say 说：…」），私聊那头一个字都收不到，比"看到她一句独白"更难受。
              // 范围只到 private:*；群聊维持关闭（群里人多，一句错话代价更大）。
              // 硬独白（draftingKind === 'hard'：工具名/错误回显/英文回执）一分不放 ——
              // 下发车的 !drafting 闸就是拦它，L621 也会把这类标读收尾、不重投。
              //
              // 2026-12-23 撤回上面这个私聊例外（老大：「私聊怎么老是把收尾发出来」「这是你架构的问题」）：
              // 保底转发不是补漏，是**替她说**。它把独白发出去的同时把 deliveredTurn 置真，
              // 于是 emptyTurn 恒为 false、纠偏重投（本该提醒她「正文不算发出去」的那条路）
              // 一次都不会触发 —— 她因此永远学不会自己调工具，老大永远收到收尾独白。
              // 架构口径：**说话只能有一个出口**（工具）；正文的语义只能是独白，永不外发。
              // 正文若存在"通常丢、零工具时才发"两种命运，等于没有稳定命运，模型学不到规律。
              // 正确链路：零工具 → 不代发 → emptyTurn/proactiveNoSend → 纠偏重投提醒她调工具 → 她真说。
              // 保底转发整段保留在 salvageEnabled 总开关下（默认关），只在确认重投链路坏死时手动开回。
              const isPrivateTurn = /^private:/.test(String(key || ''));
              const salvageOn = Boolean(salvageEnabled);
              let rescuedSend = false;
              // 2026-11-12 改向：整条保底转发分支由 salvageEnabled 控制，默认关。
              // 关掉后这里恒 false，流程直接落到下面的「纠偏重投」——不再拿正则猜正文。
              // 下面这一大段（含六轮补丁留下的注释与出站终判）先留着当开关打开时的退路，
              // 等重投路径跑够一周、数据确认无漏发，再整段删掉（届时 salvagLong/出站终判一起没了）。
              if (salvageOn && currentMode === 'reserved2' && !sendToolSucceeded && !nonReplyInfo.nonReply && (replyVerdict.ok || salvageLong)
                && !isFarewell && !isSilentMarker(rawTurnText) && !drafting && !turnVoided
                // 2026-12-20：正文如果「除了工具调用标签之外什么都没有」，绝不能当代发内容 ——
                // 否则老大在 QQ 里收到的是一串 <tool_call><function=…>。这种交给下面的打捞器
                // 按参数真发（打捞器在 private 上也生效，只是它只认发送类工具）。
                && !isOnlyTextToolCalls(rawTurnText)
                // 2026-11-10 契约边界（主防线，追本溯源）：兜底转发只救「模型这回合
                // 一个 QQ 工具都没调、真的忘了发」这一种情况。调过 mark_read /
                // set_wake_config 是显式静默，调过读取类工具说明工具面正常且有意图——
                // 这时正文按定义就是内部独白（21:03 那 3 条场景复盘正是这么漏出去的）。
                // 文本判定器历史上补了 6 轮仍拦不住，故不再靠猜「像不像人话」当主闸。
                && !turnAnyTool
                // 2026-11-08 23:48 兜底转发闸：零未读时模型「只写正文没调工具」几乎必然是
                // 内部自述（如 23:27 私聊 bootstrap 内联未读 0/0，写了三段英文自述被兜底直发）。
                // 这种场景没有新消息要回，转发正文就是泄漏。零未读 → 不兜底转发，交给回合结束
                // 安全网（5873）自动补确认已读收尾。有未读（用户真发了消息）才允许兜底转发，
                // 漏回检测（22589）只在「未读到达后 AI 没回」时重投，零未读不会误触发重投。
                // 2026-11-09 00:35 修正：本作用域里没有 `st`（会话状态是 `stTurnPre`），
                // 直接写 st.unread 会抛 ReferenceError，被事件流捕获成
                // 「事件流中断: st is not defined」→ 重连 → 再崩，日志 00:30:00 已实锤。
                // 改用 stTurnPre，且「拿不到状态」时按老行为放行 —— 异常路径宁可多兜一次，
                // 也不能因为取状态失败把正常回复吞掉。
                && (!Array.isArray(stTurnPre?.unread) || stTurnPre.unread.length > 0)
                // ── bootstrap 准入闸（2026-11-12 17:19 现场，换方向修）──────────────
                // 上面这堆文本判定器历史上补了 6 轮：11-05 21:15 打草稿、11-06 22:29 后台
                // 自述、11-08 23:27 英文独白、11-08 23:48 零未读自述、11-10 21:03 场景复盘，
                // 每补一次隔几天换个句式再漏一次。代码注释自己也写了「靠文本猜不出意图」。
                // 这一刀不猜文本，改判**回合语义**：
                //   bootstrap = 接入引导轮。prompt 一万五千字全是规则/背景/未读快照，
                //   这一轮模型在「读」，不在「回」。它吐出来的长文必然是读后感——
                //     · 11-08 23:48 私聊 bootstrap 零未读 → 三段英文自述被兜底直发；
                //     · 11-12 17:19 群 bootstrap（8 条陈旧未读）→ 英文回执被直发 5 条。
                // 工具路径完全不受影响：模型真要说话，qq_send_message 照常能发；
                // 真忘了调工具也还有纠偏重投兜着，不是把消息吞了。
                // wakeTurn.reason 在 bridge.js:23156 由每次唤醒覆盖写入，turn/end 时读到的
                // 就是本轮唤醒原因（wakeV2 形参 reason，bootstrap 升级见 22992）。
                && stTurnPre?.wakeTurn?.reason !== 'bootstrap') {
                const plainOut = mdToPlain(preprocessPaths(stripUnknownFaceTags(rawTurnText))).trim();
                if (plainOut) {
                  try {
                    // 2026-11-07 14:40 补：兜底路径此前只查整段 classifyInternalMonologue，
                    // 漏掉「真回复 + 调度自述」混合文本（"是的你是我宝宝…我就直接划走啦。去潜水了"），
                    // 整段被兜底直发 → 思考过程外泄。这里先按分句摘掉调度自述（划走/潜水/已回应过
                    // 等），只把说给对方的话兜底发出去；纯调度文本已由上方 !drafting 闸拦下。
                    const dispatchStripped = stripDispatchNarration(plainOut);
                    const dispatchText = (dispatchStripped && dispatchStripped.removed) ? dispatchStripped.text : plainOut;
                    if (dispatchStripped && dispatchStripped.removed) {
                      log(`[reserved2] ${key} 兜底转发前摘掉 ${dispatchStripped.removed} 句调度自述（不发给对方）`);
                    }
                    // 整段交给 sendToQQ：它是标准的出站路径（净化/幂等闸/表情段/长度拆分都在里面）。
                    // 不额外过 planSocialTimeline —— 那是「主动分条」用的，会把模型只写的一段
                    // 按标点劈成两条，「知道啦，反正大叔亲了就不委屈了」读起来就散了。
                    //
                    // 2026-11-05 补两道闸（老大原话：「他怎么会恁大一段，而且还自己回复自己」）：
                    //   ① 舞台提示先摘掉 —— 正文是内部独白，（小声）（眨眨眼）是给自己看的，
                    //      原样发过去就是"演独角戏"；只有动作词开头的短括号才删，带内容的保留。
                    //   ② 长段落切成 2~3 个气泡 —— 230 字一条在 QQ 里是一堵墙。
                    // 幂等闸（同一句 90s 内不重发）在 sendToQQ 里，这里不重复做。
                    const spoken = stripStageDirections(dispatchText) || dispatchText;
                    // 再过一道出站清洁：stripStageDirections 只认「动作词开头的短括号」，
                    // 像「（补一张 reply 类的表情，表示"我在听"）」这种带引号的备注会漏掉，
                    // sanitizeOutgoingBubbles 会把它整条丢掉。
                    const tidy = sanitizeOutgoingBubbles(
                      splitChatBubbles(spoken, { maxChars: 110, maxBubbles: 3 }),
                      { maxBubbles: 3, maxChars: 500, merge: true }
                    );
                    let bubbles = tidy.messages;
                    // ── 出站终判（2026-11-10，纵深防御，不是主防线）──────────
                    // 漏洞：drafting / replyVerdict 判的是**原始全文**，真正发出去的却是
                    // 摘句 + 去舞台提示 + 分气泡后的 spoken。清洗改变了文本却从未复判，
                    // 于是 21:03:50「摘掉 4 句调度自述」后残留的场景复盘
                    // （「看了一圈，没啥非回不可的…今晚群里主要在聊…」）被当成回复发到群里。
                    // ⚠️ 现场三条语料回放已证明现有判定器对「场景复盘」全部放行
                    // （mono=null 且 looksLikeChatReply=像人话），**靠文本猜不出意图**。
                    // 主防线是上面的 `!turnAnyTool` 契约闸；这里只做清洗后复判兜底，
                    // 不再新增正则，也不把这一层当成「已修好」的依据。
                    const finalOut = bubbles.join('');
                    if (finalOut) {
                      const finalMono = classifyInternalMonologue(finalOut);
                      const finalVerdict = looksLikeChatReply(finalOut);
                      // 摘过调度句说明原文是混合独白，残留要求更严：既要像人话、又不能是独白。
                      const stricter = !!(dispatchStripped && dispatchStripped.removed);
                      // salvageLong 把「过长＝内部独白」反转成了放行理由；再叠加摘句，
                      // 等于「原文不像人话 + 已摘掉调度句」还照发，必须掐掉。
                      const mixedDraft = salvageLong && stricter;
                      if (finalMono || (stricter && !finalVerdict.ok) || mixedDraft) {
                        bubbles = [];
                        log(`[reserved2] ${key} 出站终判拦截：清洗后文本仍是内部独白（${mixedDraft ? '长文草稿+摘句残留' : (finalMono || finalVerdict.reason)}），整批不发送（防思考过程/场景复盘外泄）`);
                      }
                    }
                    if (!bubbles.length) {
                      log(`[reserved2] ${key} 正文清理后只剩动作/括号备注，无可发送内容，走纠偏重投`);
                    }
                    let delivered = 0;
                    for (let i = 0; i < bubbles.length; i += 1) {
                      if (i > 0) await sleep(300 + Math.floor(Math.random() * 500)); // 像人在打字，别糊成一条
                      await sendToQQ(key, bubbles[i]);
                      if (!lastSendSucceeded(key)) break;
                      delivered += 1;
                    }
                    if (delivered > 0) {
                      rescuedSend = true;
                      log(`[reserved2] ${key} 模型只写了正文、没调发送工具 → 已兜底转发 ${delivered} 条（非工具发送，请留意）${salvageLong ? '［长文，清理后照发］' : ''}`);
                      appendActivity(`${key} [reserved2] 零工具回合，正文兜底转发 ${delivered} 条：${bubbles[0].slice(0, 60)}`);
                    } else {
                      log(`[reserved2] ${key} 正文兜底转发未送达（QQ 发送失败），留给纠偏重投`);
                    }
                  } catch (error) {
                    log(`[reserved2] ${key} 正文兜底转发出错：${error?.message ?? error}`);
                  }
                }
              } else if (currentMode === 'reserved2' && !sendToolSucceeded && turnAnyTool) {
                log(`[reserved2] ${key} 本回合模型已调 QQ 工具表达意图，正文按内部独白不代发${turnClosedByTool ? '；已显式收尾，也不纠偏重投' : ''}`);
              } else if (!salvageOn && currentMode === 'reserved2' && !sendToolSucceeded && !turnVoided && String(rawTurnText || '').trim().length >= 2) {
                // 保底转发已关（群聊恒关、私聊按 salvageOn 单独开）：零工具回合的正文不代发，
                // 只留一行可审计的记录。
                // 判定结果只用于「要不要跳过重投」，不再作为放行理由。
                log(`[reserved2] ${key} 保底转发已关闭：本回合零工具、正文 ${String(rawTurnText || '').length} 字不代发（判定=${draftingKind ?? '像人话'}）${draftingKind === 'hard' ? '，硬独白→标读收尾、不重投' : '→ 交纠偏重投'}`);
              } else if (currentMode === 'reserved2' && !sendToolSucceeded && drafting) {
                log(`[reserved2] ${key} 零工具回合，正文判定为内部独白（${draftingKind}），不兜底（交纠偏重投）`);
              } else if (currentMode === 'reserved2' && !sendToolSucceeded && !nonReplyInfo.nonReply && rawTurnText && !replyVerdict.ok) {
                log(`[reserved2] ${key} 零工具回合，正文不像人话（${replyVerdict.reason}），不兜底`);
              }
              const deliveredTurn = sendToolSucceeded || rescuedSend;
              // ── 主动唤醒零工具（2026-11-21，「人话写进正文，QQ 一条没收到」）──────
              // 现场（bridge.log 15:33:24 / 15:36:17 / 15:40:56 / 15:44:36 连续四次）：
              // morningRitual 这类主动唤醒内联未读 0/0，deliverPromptNow 不会写 turnDeliveredSeqs，
              // 于是 emptyTurn 里那条 `turnDeliveredSeqs.has(key)` 恒为 false —— 日志虽然写了
              // 「→ 交纠偏重投」，重投分支却进不去；实际发出去的是「未设置唤醒条件」的通用提醒
              // （只要求收尾，从不要求 qq_send_message），模型就把想说的话继续写进正文，如此循环。
              // 这里单列一类：私聊、零工具、正文像人话（非独白/非回执）→ 同样算「该发没发」，
              // 走纠偏提示并在提示里把「写在正文里不算发出去」讲死。bootstrap 轮仍排除（那轮在读规则）。
              const proactiveNoSend = currentMode === 'reserved2'
                && /^private:/.test(key)
                && !deliveredTurn
                && turnTools.size === 0
                && !turnVoided
                && !isFarewell
                && !isSilentMarker(rawTurnText)
                && String(rawTurnText || '').trim().length >= 2
                && draftingKind === null
                && replyVerdict.ok
                && !nonReplyInfo.nonReply
                && stTurnPre?.wakeTurn?.reason !== 'bootstrap';
              // 「一条消息都没发出去」只在**本该回话**的场合才算事故（2026-11-04）：
              //   · 私聊：对方发了消息、我们把它投给了模型 → 她必须回（或明确 mark_read）；
              //   · 群聊：沉默是合法选择（潜水/没被点名/不想接），不能强推重投，
              //     否则每轮环境唤醒都会被她追问「你刚才怎么没发消息」，比不回更出戏；
              //   · 主动 mark_read / 静默标记：她自己决定不接，尊重。
              // 2026-11-05 扩大：正文「不像人话」（内部独白/计划/清单）也等于没发出去，
              // 以前这种情况既没兜底也没重投，是最隐蔽的一种丢失。
              let emptyTurn = !deliveredTurn
                && !isFarewell
                && !isSilentMarker(rawTurnText)
                && /^private:/.test(key)
                && turnDeliveredSeqs.has(key)
                && !turnVoided
                // 2026-11-10：模型已用 mark_read / set_wake_config 明确收尾，就是它
                // 「看过了、决定不接/已经聊完了」的正式声明。旧逻辑不看这个信号，
                // 私聊发完表情收尾后又纠偏重投一轮 → 老大看到的「收尾又回一次」。
                // 2026-11-15 修正：mark_read 单独出现（整轮只看没发）不是声明，而是
                // 「以为正文就是回复」——这种必须救回来，否则话彻底消失（实测 20:38:57）。
                && (!turnClosedByTool || turnOnlyLooked)
                // 2026-11-21：主动唤醒（morningRitual 等）零未读时 turnDeliveredSeqs 不存在，
                // 上面那条闸会把「正文像人话却没调发送工具」误判成无事故 → 重投永远不触发。
                || proactiveNoSend;
              // 2026-11-11 20:45：群聊漏发不再一律「尊重沉默」。
              // 现场 20:30–20:37：glm 连续 7 轮输出了正文、却一个 QQ 工具都没调，正文被判
              // 「含工具/元信息词」→ 不兜底，而群聊又从不进 emptyTurn → 消息彻底消失，
              // 群里二十多分钟没声（老大原话「我的群聊出问题了看不到消息」）。
              // 区分两种「没发」：模型**写了正文** = 它想说，只是没走工具（值得纠偏一次）；
              // 正文为空 / 静默标记 / 纯表情标签 = 真的选择不接（尊重，不动）。
              let groupNoSend = /^group:/.test(key)
                && !deliveredTurn
                && turnDeliveredSeqs.has(key)
                && !turnVoided
                && !isFarewell
                && !isSilentMarker(rawTurnText)
                && !nonReplyInfo.nonReply
                && String(rawTurnText || '').trim().length >= 2
                && !turnClosedByTool;
              // ── 已回复去重（2026-11-10，老大报「发完表情该收尾了却又回一次」）──────
              // 现场：20:42 已回完 → 20:44 mark_read 收尾 → 换本子后已读水位没同步，
              // 旧消息被当成未读重新内联 → 模型零发送 → 纠偏重投 → 20:48 又回一次（重复且突兀）。
              // 判据：若本回合投递的这批未读，**之后**已经有我方（isSelf）回复，说明确实回过了；
              // 真漏回时，最新未读 time 会晚于所有我方回复，不会被误判。命中就直接标读收尾，不重投。
              if ((emptyTurn || groupNoSend) && turnDeliveredSeqs.has(key)) {
                const deliveredSet = turnDeliveredSeqs.get(key);
                const stDedup = getSocialV2State(key);
                const deliveredMsgs = (stDedup?.unread ?? []).filter((m) => m && deliveredSet.has(m.seq));
                const newestDeliveredAt = deliveredMsgs.length
                  ? Math.max(...deliveredMsgs.map((m) => Number(m.time) || 0)) : 0;
                const alreadyReplied = newestDeliveredAt > 0 && (stDedup?.recentMessages ?? []).some(
                  (m) => m && m.isSelf === true && m.byHuman !== true && Number(m.time) > newestDeliveredAt);
                if (alreadyReplied) {
                  const maxSeq = deliveredSet.size ? Math.max(...deliveredSet) : 0;
                  if (maxSeq > 0) acknowledgeMessagesV2(stDedup, maxSeq);
                  saveSocialV2State();
                  emptyTurn = false;
                  groupNoSend = false;
                  emptyTurnRetryCount.delete(key);
                  log(`[reserved2] ${key} 本轮未读在历史里已有更晚的我方回复（已回过）→ 直接标读至 seq${maxSeq}，跳过纠偏重投（防重复回）`);
                }
              }
              const lastIncomingSnippet = incomingTexts.length ? incomingTexts[incomingTexts.length - 1] : '';
              if (deliveredTurn) emptyTurnRetryCount.delete(key);

              // reserved2 防遗忘：每次唤醒回合结束时，若 AI 没有调用 qq_set_wake_config 设置下一次唤醒条件，
              // 则发送提醒；连续未设置达到上限后重置为默认唤醒配置。静默/后台提醒回合已在上方 continue，不触发。
              // ⚠️ 一轮里一条消息都没发出去（emptyTurn）时不发这条通用提醒：后面会用更对症的
              //    「纠偏提示」重投一轮，两个提示会抢同一个会话，白白多烧一次模型调用。
              if (pendingWakeKeys.has(key)) {
                dropPendingWakeKey(key);
                disarmPendingWakeLease(key);
                if (wakeConfigUpdatedKeys.has(key) || markReadCalledKeys.has(key)) {
                  ensureWakeableV2(getSocialV2State(key), { key });
                  wakeConfigUpdatedKeys.delete(key);
                  markReadCalledKeys.delete(key);
                  wakeConfigMissCount.delete(key);
                } else {
                  // 2026-12-25 治本：不再把「你没设唤醒条件」做成一个新回合投递。
                  // 现场（私聊会话 session-3ba7b783，00:45:07 发完两 bubble → 00:45:15 提醒投递 →
                  // 00:45:24 turn2 独白「这条要发出去，用工具发」→ 00:45:27 把同一段话拼成一条又发一遍）：
                  // 换代（12-20）后本就不该让她调已读/收尾/唤醒工具，改由桥接按默认配置安排，
                  // 可这条提醒还在发，等于每次说完话都白烧一轮全量上下文，还让她把刚说的话再说第二遍。
                  // 现在直接落默认唤醒配置，不再投递提醒回合（也不再记 miss 数）。
                  const stDef = getSocialV2State(key);
                  stDef.wakeConfig = defaultWakeConfigV2();
                  saveSocialV2State();
                  wakeConfigMissCount.delete(key);
                  log(`[reserved2] ${key} 未设唤醒条件 → 直接落默认唤醒配置（不再投递提醒回合：它只会让她把同一句再说一遍）`);
                }
              }
              // 繁忙期间被暂存的唤醒原因：当前 turn 结束后补一次（定时器类与消息类语义不同，
              // 详见 replayPendingWakeReasonsV2 的注释）。
              // 作废回合不再回放繁忙期暂存的唤醒原因：工具面没恢复前，每回放一次
              // 就多一次空转唤醒 + 一次全量上下文计费，是 21:00 积压 60 条的自我增殖源。
              if (!turnVoided) replayPendingWakeReasonsV2(key);
              else {
                const stVoid = getSocialV2State(key);
                if (Array.isArray(stVoid?.pendingWakeReasons)) stVoid.pendingWakeReasons.length = 0;
                clearPendingWakeDrainV2(stVoid);
                log(`[reserved2] ${key} 回合作废，清空暂存的唤醒原因（防积压增殖）`);
              }
              // 回合结束补确认安全网（2026-11-03 修「重复回 / 回旧话题」）：
              // 若本回合把未读 seq 内联进快照喂给了模型、AI 也确实回了话，却漏调 mark_read，
              // 那些 seq 既没推进水位也没清除未读——下一轮快照会重新翻出来「回旧话题 / 重复回」。
              // 这里补一刀：把本回合已投递、却仍滞留未读的 seq 自动确认已读（仅在「已回复」时），
              // 让陈旧未读不再滞留。未回复（AI 看了选择不接）则不动，留给 mark_read 正常收尾。
              if (turnDeliveredSeqs.has(key)) {
                const deliveredSet = turnDeliveredSeqs.get(key);
                const maxDelivered = deliveredSet.size ? Math.max(...deliveredSet) : 0;
                // 判定结论在上面的 detectNonReply 段已算好（rawTurnText / nonReplyInfo / emptyTurn），这里只做补确认。
                // groupNoSend（群聊写了正文但没调工具）不算「已回复」：一轮要把未读标读，得真有一条发出去。
                // 否则重投时上下文里的未读已经被清掉，纠偏提示对着空气说话，等于把消息彻底弄丢。
                // 2026-11-15 治本：reserved2 里「有正文」≠「回过话」——正文是内部独白，先发出去才算。
                // 旧判据把「只 mark_read、答案都写在正文里」那轮直接标读，于是下一轮快照「内联未读 0/0」、
                // 模型被注入【本轮没有新消息】引去潜水，那条消息就此石沉大海（实测 20:33:34 → 20:38:57）。
                // 现在私聊只认两种：真的投递过（deliveredTurn），或她明确收尾且确实动过（非「只看没发」）。
                const handled = deliveredTurn
                  || (turnClosedByTool && !turnOnlyLooked)
                  || (!/^private:/.test(key) && ended.reason.kind === 'completed' && rawTurnText && !nonReplyInfo.nonReply && !groupNoSend);
                const stTurn = stTurnPre;
                const stillPending = stTurn && Array.isArray(stTurn.unread)
                  && [...deliveredSet].some((seq) => stTurn.unread.some((m) => m && Number(m.seq) === seq));
                if (handled && maxDelivered > 0 && stillPending) {
                  const cleared = acknowledgeMessagesV2(stTurn, maxDelivered);
                  if (cleared > 0) {
                    log(`[reserved2] ${key} 回合已回复但漏调 mark_read，自动补确认已读至 seq${maxDelivered}（清 ${cleared} 条陈旧未读，防重复回 / 回旧话题）`);
                    saveSocialV2State();
                  }
                }
                turnDeliveredSeqs.delete(key);
              }
              // ── 硬独白不进重投（2026-11-12，保底转发关闭的配套闸）──────────────
              // 关掉保底转发后，「零工具 + 写了正文」一律走纠偏重投。但 hard 这一类
              // （含 qq_ / mark_read / 水位 / 唤醒配置 / seq、或英文完成时回执）根本不是
              // 「想说没说」——它是模型在读上下文、念工具状态。重投提示会说「把想回的话发出去」，
              // 它很可能把这串回执原样塞进 qq_send_message，等于把泄漏从正文搬到工具里。
              // 所以这一类直接标读收尾，不重投：它本来就不该开口。
              if (!salvageEnabled && draftingKind === 'hard' && (emptyTurn || groupNoSend) && turnDeliveredSeqs.has(key)) {
                const hardSet = turnDeliveredSeqs.get(key);
                const hardMaxSeq = hardSet.size ? Math.max(...hardSet) : 0;
                const stHard = getSocialV2State(key);
                if (hardMaxSeq > 0) acknowledgeMessagesV2(stHard, hardMaxSeq);
                saveSocialV2State();
                emptyTurn = false;
                groupNoSend = false;
                emptyTurnRetryCount.delete(key);
                log(`[reserved2] ${key} 零工具回合判定为硬独白（工具名/错误回显/英文回执）→ 标读至 seq${hardMaxSeq} 收尾、不重投（重投只会把同一段回执塞进发送工具）：「${String(rawTurnText || '').slice(0, 40)}」`);
              }
              // ── 2026-12-19 根修：发送工具被写成了正文 ─────────────────────────
              // 现场（老大截图）：她输出
              //   <tool_call>mcp__snowluma__qq_send_message<arg_key>key</arg_key>…
              // DSH 只把这段当普通正文，不产生真正的工具调用 → 桥上判「零发送」→ 那句话就没了，
              // 老大看到的是「明明生成了，却没发出去」。
              // 这里做窄口径抢救：只认发送类工具、只取 key + messages，交给标准出站 sendToQQ
              // （净化/幂等/拆分都在里面）；救回来就当本轮已发送，不再走纠偏重投。
              // 2026-12-20 扩口径：qfmodel 这类档只写函数标签、外面不一定包 tool_call，
              // 所以判据从「含 <tool_call>」放宽到「含 tool_call 或 function=」。
              // [临时探针 2026-12-20] 定位私聊零出站被哪道闸挡；坐实后撤掉这一行。
              log(`[diag-zero-send] ${key} snapshot emptyTurn=${emptyTurn} groupNoSend=${groupNoSend} voided=${turnVoided} anyTool=${turnAnyTool} closed=${turnClosedByTool} lookedOnly=${turnOnlyLooked} drafting=${draftingKind} private=${isPrivateTurn} delivered=${turnDeliveredSeqs.has(key)} tools=[${[...turnTools].join(',')}] rawLen=${String(rawTurnText || '').trim().length} nonReply=${nonReplyInfo.nonReply} nonReplyReason=${nonReplyInfo.reason || '-'} replyVerdict=${replyVerdict.reason || '-'} `);
              if ((emptyTurn || groupNoSend) && !turnVoided) {
                try {
                  const rescuedCall = extractTextSend(rawTurnText);
                  if (rescuedCall) {
                    const targetKey = rescuedCall.key || key;
                    let okCount = 0;
                    for (const msg of rescuedCall.messages.slice(0, 5)) {
                      if (okCount > 0) await sleep(300);
                      await sendToQQ(targetKey, msg);
                      if (!lastSendSucceeded(targetKey)) break;
                      okCount += 1;
                    }
                    if (okCount > 0) {
                      emptyTurn = false;
                      groupNoSend = false;
                      emptyTurnRetryCount.delete(key);
                      appendActivity(`${key} 正文里的工具调用已抢救执行：${rescuedCall.tool} → ${targetKey} ${okCount} 条`);
                      log(`[reserved2] ${key} 发送工具被写成正文（${rescuedCall.tool}）→ 已按参数真发 ${okCount} 条到 ${targetKey}`);
                    } else {
                      log(`[reserved2] ${key} 正文里的工具调用抢救未送达（QQ 发送失败），交给纠偏重投`);
                    }
                  } else if (looksLikeTextToolCall(rawTurnText)) {
                    log(`[reserved2] ${key} 文本含疑似工具外壳但未被打捞器认出（新格式？），留痕待补：${String(rawTurnText || '').slice(0, 80)}`);
                  }
                } catch (error) {
                  log(`[reserved2] ${key} 正文工具调用抢救异常（不影响重投）：${error?.message ?? error}`);
                }
              }
              // 事件流瞎了就别拿「零工具」当判据：DSH 的 remote.mux 一旦断开，工具事件帧就收不到，
              // turnAnyTool 必然是空——那是「我们没看见」，不是「她没调」。
              // 必须放在上面 extractTextSend 抢救之后：正文里可能写着工具调用（<tool_call>…</tool_call>），
              // 那种要先被抽成真的 qq_send_message 发出去，剩下的才是「她想说的人话」。
              // 判据本体在 mux-blind-salvage.js。
              if ((emptyTurn || groupNoSend) && !turnVoided) {
                const blind = await tryBlindSalvage({
                  key, emptyTurn, groupNoSend, turnVoided, turnAnyTool, turnStartAt, rawTurnText, nonReplyInfo,
                  sendToQQ, lastSendSucceeded, sleep, splitChatBubbles, looksLikeTextToolCall,
                  stripDispatchNarration, stripStageDirections, stripUnknownFaceTags,
                  log, appendActivity,
                });
                if (blind.sent > 0) {
                  emptyTurn = false;
                  groupNoSend = false;
                  emptyTurnRetryCount.delete(key);
                }
              }
              // 一条消息都没发出去 → 用「纠偏提示」重投一轮（最多 2 次）。
              // 为什么必须重投：二代正文不自动转发，模型不调 qq_send_message 就等于人那边什么都
              // 没收到；旧逻辑不报错、不重试，只在日志里留一行「已回复」，于是「对方发消息一直没人回」。
              if (emptyTurn || groupNoSend) {
                const attempt = (emptyTurnRetryCount.get(key) ?? 0) + 1;
                const maxAttempts = Number(cfg.socialV2?.wake?.emptyTurnRetryMax) || 2;
                if (attempt <= maxAttempts) {
                  emptyTurnRetryCount.set(key, attempt);
                  addPendingWakeKey(key);
                  armPendingWakeLease(key);
                  deliverPrompt(key, buildNoSendRetryPrompt(lastIncomingSnippet)).then((result) => {
                    if (result && result.ok === false) {
                      dropPendingWakeKey(key);
                      disarmPendingWakeLease(key);
                    }
                  }).catch((error) => {
                    dropPendingWakeKey(key);
                    disarmPendingWakeLease(key);
                    log(`[reserved2] ${key} 纠偏提示投递失败: ${error?.message ?? error}`);
                  });
                  log(`[reserved2] ${key} 本轮零发送（${groupNoSend ? '群聊写了正文但没调 QQ 工具' : (nonReplyInfo.reason || replyVerdict.reason || '未投递')}）→ 投递纠偏提示重投 (${attempt}/${maxAttempts})`);
                } else {
                  emptyTurnRetryCount.delete(key);
                  // 2026-11-17 16:15（老大：「规矩要实时更新，不能定死」）：
                  // 同一档连续 maxAttempts 轮都零发送，等于这档在 DSH 里看不见/不会调工具
                  // （实测 zhipu/glm-4-flash、glm-4-flash-250414 带 99 个工具仍然只回正文，
                  // 请求 200、链不降级，群聊能哑火半小时）。以前只能人工改 config 换档，
                  // 现在直接把光标推进到下一档，下一轮就换模型；链上无档时 advanceModelChain 自己会 park。
                  const switched = advanceModelChain(key, '连续零发送（疑不会调工具）');
                  log(`[reserved2] ${key} 连续 ${maxAttempts} 轮零发送，放弃重投${switched ? '，已自动顺延下一档模型' : '（链上暂无可用档，等冷却/额度恢复）'}`);
                }
              }
              if (ended.reason.kind === 'completed' && ended.text.trim()) {
              if (!createMuxTurnEndCompletedImpl) createMuxTurnEndCompletedImpl = createMuxTurnEndCompleted({ SILENT_MARKER, describeHits, SENSITIVE_RE, acknowledgeMessagesV2, allFailStreak, appendActivity, cfg, clampKindCeiling, clearThrottleStreak, currentContextTokens, currentMode, emptyTurnStreak, ensureChatModel, getModelSelectionEpoch, getSocialV2State, handleModelFailure, intelligentIntegration, isAccountGatedTier, isCapacityErrorMsg, isModelRouteErrorMsg, isNetworkErrorMsg, isPromptOverflowError, isSilentMarker, isSocialEnabled, isUpstreamConnFailure, isUpstreamSoftFailMsg, lastSendSucceeded, log, logThrottled, maybeRestoreModelChain, mdToPlain, modelChainCapFails, modelChainCursor, modelChainDemotedAt, notifyOwnerOutboundBlocked, outboundOptions, overflowAftershock, pickBiggerWindowTier, planSocialTimeline, preprocessPaths, promptOverflowAscendAt, promptOverflowStreak, recoverPromptOverflow, recoverSwitchCompactionFailure, resolveSessionModel, rollbackReadStateIfNoReplyV2, sanitizeOutbound, saveModelChainState, saveSocialV2State, scheduleCapacityRetry, sendBurstToQQ, sendToQQ, setModelSelectionEpoch, shouldAuditKey, shouldBlockSilentReply, socialState, tierQuotaStrikes, turnDeliveredSeqs });
              await createMuxTurnEndCompletedImpl({ ended, frame, isFarewell, key, rescuedSend, sendToolSucceeded, turnVoided });
              }
  };
}
