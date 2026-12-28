import { createRecordSessionUsage } from './bridge-record-session-usage.js';
import { log, logThrottled } from './bridge-log.js';
import { createRecordSessionSnapshot } from './bridge-record-session-snapshot.js';
import { createRebuildInFlightCollector } from './bridge-rebuild-in-flight-collector.js';
import { createTurnCollector, unwrap } from './dsh/dsh-client.js';
import { collectors, queued, lastSendFailed, keyContextCache, modelAppliedSessions, sessionOnVisionModel, sessionStickyVision, pending, sessionModelCache, modelChainCapFails, modelChainCursor, codeartsConcurrencyWaits, modelTierQuarantine, tierHealth } from './bridge-state.js';
import { createArmPendingWakeLease } from './bridge-arm-pending-wake-lease.js';
import { createForceBreakStuckTurn } from './bridge-force-break-stuck-turn.js';
import { default as path } from 'node:path';
import { createRefreshMode } from './bridge-refresh-mode.js';
import { normalizeOwnerQQ } from './text/text-guards.js';
import { createRefreshPresetList } from './bridge-refresh-preset-list.js';
import { createModePreset } from './bridge-mode-preset.js';
import { modeAllowed } from './bridge-islands-peel-2.js';
import { createHideArchivedProjection } from './bridge-hide-archived-projection.js';
import { HOME_SESSION_ID as HOME_SESSION_SID, shouldHideProjection as shouldHideSessionProjection, hideProjection as hideSessionProjection } from './lib-projcache-hide.mjs';
import { createStopRetiredSessionWork } from './bridge-stop-retired-session-work.js';
import { canArchiveSession, isDailyQuotaError, nextMidnightTs } from './bridge-pure-utils-misc.js';
import { createArchiveRetiredGroupSessions } from './bridge-archive-retired-group-sessions.js';
import { createForgetConversationCaches } from './bridge-forget-conversation-caches.js';
import { createDropStickySession } from './bridge-drop-sticky-session.js';
import { default as fs } from 'node:fs';
import { createRecoverPromptOverflow } from './bridge-recover-prompt-overflow.js';
import { createCaptureCarryOverBeforeRetire } from './bridge-carryover.js';
import { isMineMessage, relativeAgeText } from './pure-helpers.js';
import { isSystemNotice } from './system-notice.js';
import { normalizeForRepeat, isStaleWakeAfterReceipt } from './repeat-guard.js';
import { createBuildCarryOverLine } from './bridge-build-carry-over-line.js';
import { createSaveAgentTokenGrace } from './bridge-save-agent-token-grace.js';
import { createLoadAgentTokenGrace } from './bridge-load-agent-token-grace.js';
import { createAgentTokenInGrace } from './bridge-agent-token-in-grace.js';
import { createMarkRetiredSessionTitle } from './bridge-mark-retired-session-title.js';
import { createRetireSession } from './bridge-session-retire.js';
import { default as crypto } from 'node:crypto';
import { createFlushQueue } from './outbound/outbound-flush-queue.js';
import { createStartSnowlumaWatch } from './bridge-start-snowluma-watch.js';
import { createIsTierQuotaExhausted } from './bridge-is-tier-quota-exhausted.js';
import { isUpstreamBillingWall } from './quota-scope-policy.js';
import { createIsTierHardFail } from './bridge-is-tier-hard-fail.js';
import { createHandleModelFailure } from './bridge-model-failure.js';
import { raccoonRiskNoteFailure } from './raccoon/raccoon-risk-guard.js';
import { noteTierFailure, quarantineProvider } from './bridge-islands-peel-1.js';
import { familyOfProvider, isUpstreamRateLimit, cooldownFamilyTargets, nextTierOutsideFamily } from './tier/tier-family-lib.js';
import { shouldReactToTierFailure } from './bridge-pure-utils.js';
import { createIsConversationBusyV2 } from './bridge-is-conversation-busy-v2.js';
import { createClearSocialV2Timers } from './bridge-clear-social-v2-timers.js';
import { createCancelPendingEntry } from './bridge-cancel-pending-entry.js';
// 阶段函数：runStage07b（原 D:/qq-bridge-split/src/bridge-stage-07.js L690~L1395，共 706 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage07b(__ctx) {
  const { scope } = __ctx;
scope.buildBegHintLine = scope.buildBegHintLine;

  /**
   * 主账是不是真没钱了（跌破余额熔断线）。
   *
   * 这是「没饭钱」最贴切的判定：群聊讨饭挂在群预算上，私聊没有预算可看，
   * 所以直接用真实余额判。读不到账本一律按"还有钱"处理 ——
   * 宁可错过一次讨饭，也别在账上有钱的时候装穷（那是在骗朋友的钱）。
   */
  // 函数体已搬到 src/bridge-is-balance-stopped.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isBalanceStoppedImpl = null;
  // isBalanceStopped 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 私聊讨饭提示（2026-10-27 老大要求：给朋友那条私聊也整个讨饭）。
   *
   * 为什么单开一条分支：群聊讨饭绑在「额度见底」上（见 buildBegLine 与 tryOpenBegLicense），
   * 而 `groupBudgetOf()` 只认 `group:` 前缀 —— 私聊拿不到 budget，那份文案永远走不到。
   * 私聊本来也不限流、没有额度可烧，所以触发条件改成**最近聊到饭/钱这类话题**。
   *
   * 节制：与群聊共用 begTimes，因此冷却（2h）和每天上限（3 次）一样生效，
   * 不会变成见人就卖惨。且只对配置里显式给了称呼/台词的私聊对象生效，
   * 没配的人行为完全不变。
   *
   * 记账时机与群聊不同是有意的：群聊靠 begLicense.used 在"真说出话"时才落账，
   * 因为 stop 档可能拦下它；私聊没有这道闸门，注入即开口，所以这里直接记。
   */
  // 函数体已搬到 src/bridge-build-private-beg-hint-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildPrivateBegHintLineImpl = null;
  // buildPrivateBegHintLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  function rememberModel(sessionId, selection) {
    const model = selection?.model;
    if (typeof model === 'string' && model) {
      scope.sessionModels.set(sessionId, { model, provider: selection?.provider });
    }
  }

  /** 摄入一条会话事件到 token 账本；任何异常都不能影响 QQ 主链路。 */
  // 函数体已搬到 src/bridge-record-session-usage.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordSessionUsageImpl = null;
  function recordSessionUsage(...args) {
    if (!recordSessionUsageImpl) recordSessionUsageImpl = createRecordSessionUsage({ log: log, rememberModel, sessionModels: scope.sessionModels, tokenLedger: scope.tokenLedger });
    return recordSessionUsageImpl(...args);
  }
  scope.recordSessionUsage = recordSessionUsage;

  /**
   * 处理会话开场快照：
   * 1. `projections.tokenUsage` 是**整条会话日志**的权威累计桶（含桥接启动前的历史）；
   * 2. `records` 是最近若干条历史事件，用来回填「逐轮花费」。
   * 重连时该帧会重新下发，账本内部按 (turn, step, retry) + seq 做幂等折叠，不会翻倍。
   */
  // 函数体已搬到 src/bridge-record-session-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordSessionSnapshotImpl = null;
  function recordSessionSnapshot(...args) {
    if (!recordSessionSnapshotImpl) recordSessionSnapshotImpl = createRecordSessionSnapshot({ log: log, rememberModel, rebuildInFlightCollector, sessionModels: scope.sessionModels, tokenLedger: scope.tokenLedger, nominalModel: scope.nominalModel, cfg: scope.cfg });
    return recordSessionSnapshotImpl(...args);
  }
  scope.recordSessionSnapshot = recordSessionSnapshot;

  /**
   * 重连后重建「断线时正在跑的那个回合」的 collector。
   *
   * 为什么必须有这一步：`pumpMux` 的 finally 会在断线时清空 `collectors`（否则重连后
   * 旧状态会让回复重复累加）。而重连时 DSH **只**通过开场快照重放历史 —— 快照被刻意
   * 排除在事件通道之外（否则历史回合会被当成新回合重复发送）。于是断线前发出的
   * `turn/start` 再也补不回来：重连后到达的 live `turn/end` 找不到对应回合，
   * `createTurnCollector.push()` 返回 null ⇒ **这一轮的回复被静默丢弃**（QQ 上没消息、
   * 日志里没记录、token 却照付）。
   *
   * 修法：只把「有 turn/start 但没有 turn/end」的回合重放进 collector ——
   * 这些正是断线那一刻仍在进行的回合。已结束的回合一律不喂，所以不会重复回复。
   */
  // 函数体已搬到 src/bridge-rebuild-in-flight-collector.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let rebuildInFlightCollectorImpl = null;
  function rebuildInFlightCollector(...args) {
    if (!rebuildInFlightCollectorImpl) rebuildInFlightCollectorImpl = createRebuildInFlightCollector({ createTurnCollector: createTurnCollector, collectors: collectors, log: log, visionWorkerSessionId: scope.visionWorkerSessionId, slangLearnerSessionId: scope.slangLearnerSessionId, restoredDeliveredTurns: scope.restoredDeliveredTurns, v2TurnStartAt: scope.v2TurnStartAt , state: scope.state, aiSent: scope.aiSent, getSlangLearnerSessionId: () => scope.slangLearnerSessionId, getState: () => scope.state });
    return rebuildInFlightCollectorImpl(...args);
  }

  // 唤醒“防卡死”租约：正常应在 turn/end 时删除 pendingWakeKeys；若 DSH 接受了但一直没回合结束，
  // 租约到期后强制解除 busy 标记，避免该会话永久无法被唤醒。
  // 时长与 TURN_BUSY_LEASE_MS 对齐（原为 30 分钟）：两者描述的是同一件事——“这个会话正在处理
  // 一个回合”。turn 租约 3 分钟已实证有效；30 分钟这条会让卡住的会话整整半小时不说话
  // （实测 2026-10-27 23:13:48 起判忙、23:14:12 后静默）。正常回合应在 turn/end 删除本标记，
  // 租约只是兜底，3 分钟足以覆盖正常回合（实测 60~90 秒）；放太长的代价是机器人长时间失声。
  // 函数体已搬到 src/bridge-arm-pending-wake-lease.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let armPendingWakeLeaseImpl = null;
  function armPendingWakeLease(...args) {
    if (!armPendingWakeLeaseImpl) armPendingWakeLeaseImpl = createArmPendingWakeLease({ dropPendingWakeKey: scope.dropPendingWakeKey, pendingWakeLeaseTimers: scope.pendingWakeLeaseTimers, TURN_BUSY_LEASE_MS: scope.TURN_BUSY_LEASE_MS });
    return armPendingWakeLeaseImpl(...args);
  }
  scope.armPendingWakeLease = armPendingWakeLease;
  function disarmPendingWakeLease(key) {
    const old = scope.pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    scope.pendingWakeLeaseTimers.delete(key);
  }
  scope.disarmPendingWakeLease = disarmPendingWakeLease;
  function clearAllPendingWakeLeases() {
    for (const t of scope.pendingWakeLeaseTimers.values()) clearTimeout(t);
    scope.pendingWakeLeaseTimers.clear();
  }
  scope.clearAllPendingWakeLeases = clearAllPendingWakeLeases;

  /**
   * 强制拆掉挂死的会话状态：清 busy 标记 + 停掉 DSH 侧挂死的工作。
   *
   * 触发时机：会话的 busy 标记（pendingWake 或回合起始时间）**超过 TURN_HARD_LIMIT_MS**
   * 仍未恢复。这正是「SnowLuma 掉线 → 回合收不到尾 → 唤醒不断重置租约 → 永久判忙」
   * 的最终出口：软租约（3 分钟）会被反复刷新而永不到期，只有硬上限能兜住。
   *
   * 拆的时候要同时做两件事，缺一不可：
   *   · 清内存标记（pendingWakeKey / turn 起始时间）→ 桥接立刻不再判忙，新唤醒能进；
   *   · 停掉 DSH 侧那个挂死的会话工作 → 否则 DSH 那边仍挂着 running，
   *     新唤醒投进去会继续排队，白等一个回合。
   * collector 保留（与软租约到期行为一致）：万一只是慢而不是死，迟到回复仍会 flush。
   */
  // 函数体已搬到 src/bridge-force-break-stuck-turn.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let forceBreakStuckTurnImpl = null;
  function forceBreakStuckTurn(...args) {
    if (!forceBreakStuckTurnImpl) forceBreakStuckTurnImpl = createForceBreakStuckTurn({ log: log, dropPendingWakeKey: scope.dropPendingWakeKey, disarmPendingWakeLease: scope.disarmPendingWakeLease, turnHardLimitNoted: scope.turnHardLimitNoted, TURN_HARD_LIMIT_MS: scope.TURN_HARD_LIMIT_MS, v2TurnStartAt: scope.v2TurnStartAt, api: scope.api });
    return forceBreakStuckTurnImpl(...args);
  }
  scope.forceBreakStuckTurn = forceBreakStuckTurn;

  /**
   * DSH 重启（端口变化）后清掉所有会话的回合标记。
   *
   * 事故现场（2026-11-07 01:00）：DSH 桌面版每次重启都会换端口，桥接在
   * resyncDshBaseUrl 里检测到端口变化后只就地切换地址、重铸凭据，**没清回合标记**。
   * 于是旧 DSH 实例里在跑的回合被杀了，桥接侧的 v2TurnStartAt / collector /
   * turnLastEventAt 却还活着 —— isConversationBusyV2 一直判 `turnAlive` 忙，
   * 新消息的唤醒全被暂存积压，要等 TURN_HARD_LIMIT_MS（默认 60 分钟）才拆。
   * 用户侧看到的就是「又出现排队任务积压」，而且每次 DSH 重启都复现一次。
   *
   * 这里与 reset 同口径：把回合标记一次性清掉。DSH 重启后那些回合已死，清掉才能让
   * 会话立刻解锁、积压的唤醒重新投递（未读消息本身在 QQ 侧不丢，会重新被扫到）。
   * 纯函数式签名（所有状态从入参拿），便于离线用例按源码切段直接跑。
   */


  // DSH 可用性探活 + 重启容错队列：
  // DSH 重启期间收到的 QQ 消息先入队（不丢），DSH 恢复后按序补投。
  scope.dshReady = false;
  scope.dshCheckStarted = false;
  scope.snowlumaWatchStarted = false; // SnowLuma 上游健康探测只启动一次（见 startSnowlumaWatch）
  // 启动初值取本地持久化模式（state/mode.json），而不是硬编码 'chat'。
  // 2026-10-26 修：桥接比 DSH 先起来时，初值 chat 会让已存在的二代会话在
  // DSH 就绪前的整段时间里全部 403「该接口仅 reserved2 模式可用」，
  // 模型会在这一窗口里反复探测、白烧回合。
  scope.currentMode = (() => {
    try {
      const local = scope.readJsonSafe(path.join(scope.STATE_DIR, 'mode.json'), null);
      return scope.normalizeModeInput(local?.mode) || 'chat';
    } catch {
      return 'chat';
    }
  })(); // chat | closed-agent | reserved（仿真模式，由 DSH settings / state/mode.json 驱动）
  scope.lastMode = scope.currentMode;
  // closed-agent 模式使用的 DSH agent preset：留空表示「用 DSH 自己声明的默认 preset」。
  // 旧版本这里硬编码 'router-standard'，但 DSH 0.1.5 已移除该 preset，硬编码会导致
  // 创建出的会话挂不上 preset，进而被 DSH 套上 standard（含本地工具）。
  scope.closedAgentPreset = '';
  // DSH 侧真实的 preset 清单与默认 preset：旧版本这里是硬编码的 'router-standard'，
  // 但 DSH 0.1.5 已不存在该 preset，硬编码会让 closed-agent 模式永远挂不上 preset。
  scope.dshPresetIds = [];        // 当前 DSH 可用的 preset id 列表（agentPresets/list）
  scope.dshDefaultPreset = '';    // DSH settings `agent-presets.default`，取不到时用列表里的 isDefault
  scope.queuedHintAt = scope.APP_STATE.session.queuedHintAt;
  scope.QUEUE_MAX = 50;
  scope.QUEUE_HINT_COOLDOWN_MS = 30_000;
  const queueRetries = scope.APP_STATE.session.queueRetries;

  // reset 竞态导致 ensureSession 抛「会话创建期间已重置」时，把消息放回队列稍后重试。
  // 已在队列中的相同文本不重复入队。
  scope.enqueueForRetry = (key, promptText, opts = {}) => {
    const items = queued.get(key) ?? [];
    if (!items.some((it) => it.promptText === promptText)) {
      if (items.length >= scope.QUEUE_MAX) {
        items.shift();
        log(`队列满（${scope.QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason, retryTransport: !!opts.retryTransport });
      queued.set(key, items);
    }
    queueRetries.delete(key); // 新消息入队视为新的机会，重置退避计数
    setTimeout(() => { scope.flushQueue(); }, 3000);
  };

  // 从 DSH settings 读取桥接模式；命名空间未注册时回退本地 state/mode.json
  // 函数体已搬到 src/bridge-refresh-mode.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let refreshModeImpl = null;
  async function refreshMode(...args) {
    if (!refreshModeImpl) refreshModeImpl = createRefreshMode({ unwrap: unwrap, normalizeOwnerQQ: normalizeOwnerQQ, log: log, path: path, api: scope.api, dshDefaultPreset: scope.dshDefaultPreset, dshReady: scope.dshReady, currentMode: scope.currentMode, cfg: scope.cfg, closedAgentPreset: scope.closedAgentPreset , settingFromDshNamespace: scope.settingFromDshNamespace, normalizeModeInput: scope.normalizeModeInput, readJsonSafe: scope.readJsonSafe, STATE_DIR: scope.STATE_DIR, getDshReady: () => scope.dshReady , setDshDefaultPreset: (v) => { scope.dshDefaultPreset = v; }, setCurrentMode: (v) => { scope.currentMode = v; }, setClosedAgentPreset: (v) => { scope.closedAgentPreset = v; } });
    return refreshModeImpl(...args);
  }
  scope.refreshMode = refreshMode;

  /** 拉取 DSH 当前可用的 agent preset 清单（供控制台下拉与 closed-agent 兜底使用）。 */
  // 函数体已搬到 src/bridge-refresh-preset-list.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let refreshPresetListImpl = null;
  async function refreshPresetList(...args) {
    if (!refreshPresetListImpl) refreshPresetListImpl = createRefreshPresetList({ unwrap: unwrap, log: log, api: scope.api, setDshPresetIds: (v) => { scope.dshPresetIds = v; }, getDshDefaultPreset: () => scope.dshDefaultPreset, setDshDefaultPreset: (v) => { scope.dshDefaultPreset = v; }});
    return refreshPresetListImpl(...args);
  }
  scope.refreshPresetList = refreshPresetList;

  /** 当前模式是否允许该会话进入 */


  /**
   * 解析一个 preset 名。
   *
   * strict=false（closed-agent，仅 owner 私聊）：名字不可用时回退到 DSH 默认 preset ——
   *   那里本来就用完整工具面，回退不构成提权。
   * strict=true（chat / reserved / reserved2，会话可能属于 QQ 群）：名字不可用时返回 ''，
   *   表示「没有可安全使用的 preset」，由调用方拒绝建会话（fail-closed）。
   *   **绝不能回退到 DSH 默认 preset（standard）**：standard 含 bash/文件读写等本地工具，
   *   一旦套在群聊会话上，群友即可驱动一个能操作本机的 agent（见 RULES.md「无本地工具」）。
   */
  // 函数体已搬到 src/bridge-resolve-preset-name.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolvePresetNameImpl = null;
  // resolvePresetName 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 当前模式下的会话预设；返回 undefined 表示「该模式下没有可安全使用的 preset」 */
  // 函数体已搬到 src/bridge-mode-preset.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let modePresetImpl = null;
  function modePreset(...args) {
    if (!modePresetImpl) modePresetImpl = createModePreset({ log: log, logThrottled: logThrottled, resolvePresetName: scope.resolvePresetName, closedAgentPreset: scope.closedAgentPreset, dshPresetIds: () => scope.dshPresetIds });
    return modePresetImpl(...args);
  }
  scope.modePreset = modePreset;

  /** 判断一个会话 key 是否仍被当前模式/白名单允许（供唤醒调度与 HTTP 路由共用）。 */
  function isSessionAllowedInCurrentMode(key) {
    const m = /^(group|private):(\d+)$/.exec(key);
    if (!m) return false;
    return modeAllowed(key, m[1], Number(m[2]), scope.cfg, scope.currentMode);
  }
  scope.isSessionAllowedInCurrentMode = isSessionAllowedInCurrentMode;

  function sessionPolicy(key) {
    return JSON.stringify([scope.currentMode, scope.modePreset(key, scope.currentMode, scope.cfg) ?? '', scope.currentMode === 'closed-agent' ? scope.cfg.ownerQQ : null]);
  }
  scope.sessionPolicy = sessionPolicy;

  function isCurrentSession(key, sessionId) {
    return scope.isSessionAllowedInCurrentMode(key) && scope.state.sessions[key] === sessionId
      && scope.state.sessionPolicies[key] === scope.sessionPolicy(key);
  }
  scope.isCurrentSession = isCurrentSession;

  /**
   * 这个 key 是不是「老大本人的私聊」——记忆只喂给这一个会话。
   * 群聊和其他私聊一律不喂：记忆是只对我们俩说的话。
   */
  // isOwnerPrivateKey 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 「老大自己的窗口」集合——跨私聊内容注入 & 跨窗口主动发消息授权，只认这些。
   *
   * 背景（2026-10-30 修）：原本跨私聊把白名单里**所有**私聊都当成"老大的其他窗口"，
   * 于是把真人第三方的私聊内容注入老大上下文、还授权 bot 主动去那些号发消息，
   * 表现为"串号 / 两个工作区一起处理"。现在明确区分：只有 ownPrivateKeys 里的号
   * （默认含 ownerQQ，可在此追加老大多开号）才是"自己窗口"，其余第三方私聊一律隔离。
   */
  // 函数体已搬到 src/bridge-own-private-key-set.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ownPrivateKeySetImpl = null;
  // ownPrivateKeySet 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // isOwnPrivateKey 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 记忆注入条数上限（可配：socialV2.worldMemoryLimit，默认 40 轮）。
   * 分档：scope.worldMemoryLimit 优先（群/私各配各的），缺省回落到顶层同名字段。
   * 记忆是私聊专属注入（群聊从不喂），所以私聊档位影响的是「她记得我们之间多少事」。
   */
  function worldMemoryLimit(key) {
    const scopeRaw = scope.scopeCfg(key).num('worldMemoryLimit', NaN, 0, 200);
    const raw = Number.isFinite(scopeRaw) ? scopeRaw : Number(scope.cfg.socialV2?.worldMemoryLimit);
    if (!Number.isFinite(raw)) return 40;
    return Math.max(0, Math.min(200, Math.round(raw)));
  }
  scope.worldMemoryLimit = worldMemoryLimit;


  // ── 「被换掉的会话」归档策略（2026-11-05）────────────────────────────────
  //
  // 私聊不归档是 2026-10-27 事故后立的规矩，目的是「别把主人正在看的历史收走」。
  // 它挡的是**活会话**；但桥接自己换下来的死会话（retireSession 之后、没有任何映射
  // 指向它、文件也早就不动了）留在列表里只是噪音 —— 老大 2026-11-05 的原话就是
  // 「旧会话没有及时清理」。
  //
  // 所以新增一条**收窄**的例外，三个条件必须同时成立才敢归档私聊：
  //   ① 这个会话是桥接自己建的（state.bridgeSessions 有登记，GUI 手开的永远不在册）；
  //   ② 现在没有任何 key 映射到它（确定不是活会话）；
  //   ③ 会话文件 SESSION_QUIET_MS 内没有被写过（真的安静了，不是刚建出来还没跑）。
  // 任一不满足就跳过，等 30 分钟一轮的清扫再判一次。配置 sessionRetention.archiveSupersededPrivate=false 可一键关掉。
  const SESSION_QUIET_MS = 10 * 60_000;
  scope.SESSION_RETENTION_DEFAULTS = Object.freeze({
    archiveSupersededPrivate: true,
    quietMs: SESSION_QUIET_MS,
    sweepMinAgeMs: 30 * 60_000,
    sweepLimit: 30,
  });
  // 函数体已搬到 src/bridge-session-retention-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sessionRetentionCfgImpl = null;
  // sessionRetentionCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 这个「刚被换掉」的会话现在能不能归档？
   * 只看私聊的收窄例外 —— 群聊照旧由 canArchiveSession 直接放行。
   *
   * @param probe.mtime 调用方已经探到的文件时间（清扫批量走查时避免每条都去 stat 一遍）
   */
  // 函数体已搬到 src/bridge-can-archive-superseded-private.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.canArchiveSupersededPrivateImpl = null;
  // canArchiveSupersededPrivate 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 让 DSH 停下一个已经不再属于桥接的会话：先清队列再取消在途 turn，最后归档。
   * 拆出来是因为所有「撤销映射」的路径都必须做同样的事（retireSession / session-reset /
   * workspace-reset / reset，以及控制台的二代状态重置）—— 少一处就会留下
   * 「DSH 还在烧 token、桥接已经收不到也发不出」的静默黑洞。
   *
   * 归档受 canArchiveSession 守卫：私聊只停工作、不归档（2026-10-27）。
   */
  /**
   * 归档后隐藏 projcache 投影（2026-12-08 源头根治）。
   *
   * 为什么必须有这一步：DSH 的 archiveSession 是空操作（实测 session/list 内存态不减、
   * workspace.json 不回写、asar 主包无实现、无任何删除端点）。归档调用返回成功，
   * 但会话仍挂在 DSH 聊天列表里——这就是「越清越堆」的根。
   * 唯一实测可行的「隐藏」= 把该会话的 projcache 投影文件移入隔离区（25s 未重建，
   * 且保留源文件、可原样移回恢复）。等价于社区 claude-code-log 的 [ARCHIVED]：
   * 从列表移除、数据留着。
   *
   * 安全：纯判据模块内硬编码家会话永不隐藏；这里再叠加「当前活跃映射」保护集；
   *       只隐藏归档成功的旧会话，移动而非删除，失败只记日志不影响主流程。
   */
  // 函数体已搬到 src/bridge-hide-archived-projection.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let hideArchivedProjectionImpl = null;
  function hideArchivedProjection(...args) {
    if (!hideArchivedProjectionImpl) hideArchivedProjectionImpl = createHideArchivedProjection({ HOME_SESSION_SID: HOME_SESSION_SID, shouldHideSessionProjection: shouldHideSessionProjection, hideSessionProjection: hideSessionProjection, log: log , state: scope.state});
    return hideArchivedProjectionImpl(...args);
  }

  // 函数体已搬到 src/bridge-stop-retired-session-work.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let stopRetiredSessionWorkImpl = null;
  function stopRetiredSessionWork(...args) {
    if (!stopRetiredSessionWorkImpl) stopRetiredSessionWorkImpl = createStopRetiredSessionWork({ log: log, canArchiveSession: canArchiveSession, canArchiveSupersededPrivate: scope.canArchiveSupersededPrivate, hideArchivedProjection, api: scope.api , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS});
    return stopRetiredSessionWorkImpl(...args);
  }
  scope.stopRetiredSessionWork = stopRetiredSessionWork;

  /**
   * 把某个群聊 key 登记过的历史会话逐个归档（2026-10-27）。
   *
   * 调用时机：每次**该群新建会话成功之后**。语义是「建新的，顺手把旧的收进柜子」，
   * 不再依赖 retireSession 那次 fire-and-forget 的归档是否真的落地。
   *
   * 硬约束：只处理 `group:`。私聊的会话一律不碰 —— 那是主人自己在 DSH 里
   * 可能要翻的历史，桥接没有资格替他归档。
   *
   * 幂等：DSH 对已归档的会话再归档不会报错；真报错也只记日志，不影响主流程。
   */
  // 函数体已搬到 src/bridge-archive-retired-group-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let archiveRetiredGroupSessionsImpl = null;
  async function archiveRetiredGroupSessions(...args) {
    if (!archiveRetiredGroupSessionsImpl) archiveRetiredGroupSessionsImpl = createArchiveRetiredGroupSessions({ canArchiveSession: canArchiveSession, log: log, hideArchivedProjection, api: scope.api , state: scope.state, withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, saveState: scope.saveState});
    return archiveRetiredGroupSessionsImpl(...args);
  }
  scope.archiveRetiredGroupSessions = archiveRetiredGroupSessions;

  /**
   * 清掉「按会话 key 记账」的内存态。
   *
   * 为什么单独抽出来：这些 Map/Set 分散在文件各处，退役路径（retireSession）、
   * 手动重置（/api/session/reset、/reset、workspace reset）、二代状态重置
   * 各自只清了其中一部分 —— 于是「哪个 key 清哪个不清」完全靠人记。
   * 结果是有界但真实的慢性泄漏：被移出白名单的会话，其 lastSendFailed、
   * 限流时间戳会一直留在内存里。所有撤销会话映射的路径都必须调用这里。
   */
  // 函数体已搬到 src/bridge-forget-conversation-caches.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let forgetConversationCachesImpl = null;
  function forgetConversationCaches(...args) {
    if (!forgetConversationCachesImpl) forgetConversationCachesImpl = createForgetConversationCaches({ lastSendFailed: lastSendFailed, activeWaits: scope.activeWaits, queuedHintAt: scope.queuedHintAt, slangSubmitTimes: scope.slangSubmitTimes, feedbackTimes: scope.feedbackTimes, wakeConfigMissCount: scope.wakeConfigMissCount, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, markReadCalledKeys: scope.markReadCalledKeys });
    return forgetConversationCachesImpl(...args);
  }

  // 会话出生时间（key -> Date.now()）：会话定时轮换用。放独立 Map 而不是塞进
  // socialV2 状态，因为 retireSession 不清 socialV2.conversations（token 要延续），混进去会残留旧值。
  // 2026-10-29：同时落盘到 state.sessionBornAt，否则每次重启都把「会话几岁了」清零，轮换永远不触发。
  scope.sessionBornAtMap = scope.APP_STATE.session.sessionBornAtMap;
  // 到龄但因「正忙」没能立刻轮换的会话：回合一结束就补做（见 runPendingRetire）。
  scope.pendingRetireKeys = scope.APP_STATE.session.pendingRetireKeys;
  // 私聊上下文水位轮换的冷却（key -> ts）：换本子后账本里还留着旧一轮的上下文，
  // 没冷却会在同一秒又判一次「超水位」，把刚建好的新本子再拆一次。
  scope.privateCtxRotatedAt = scope.APP_STATE.session.privateCtxRotatedAt;

  // ── 2026-10-28：DSH 1261「Prompt exceeds max length」自愈 ────────────────
  //
  // owner 私聊是粘性会话（config.socialV2.stickySessions 钉死 sessionId，为了
  // 「sessions.json 丢一次也不断记忆」）。代价是历史只增不减 —— 一旦顶到 DSH 的
  // prompt 上限，这条会话就永久 1261（实测 8 次，全在 private:<qq-id>）。
  // 老代码只把错误原样丢给 QQ，既不重置也不重试，私聊从此哑掉。
  //
  // 修法两步，缺一不可：
  //   ① retireSession(key) —— 停用旧映射，下一条消息用全新会话（历史不丢，只是不带入新会话）；
  //   ② 摘掉 config.stickySessions 的钉死项 —— 否则重启时 applyStickySessions()
  //      发现「磁盘上会话还在、又没被归档」就会把它原样找回，1261 立刻复发。
  // 另加 10 分钟冷却：若单条消息本身超长，重置后仍会 1261，冷却避免「重置↔超限」死循环。
  const PROMPT_OVERFLOW_COOLDOWN_MS = 10 * 60 * 1000;
  const promptOverflowAt = scope.APP_STATE.session.promptOverflowAt;


  /** 从 config.socialV2.stickySessions 摘除某 key 的钉死项（原子写，失败只记日志）。 */
  // 函数体已搬到 src/bridge-drop-sticky-session.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let dropStickySessionImpl = null;
  function dropStickySession(...args) {
    if (!dropStickySessionImpl) dropStickySessionImpl = createDropStickySession({ path: path, fs: fs, log: log, cfg: scope.cfg , ROOT: scope.ROOT, readJsonSafe: scope.readJsonSafe});
    return dropStickySessionImpl(...args);
  }
  scope.dropStickySession = dropStickySession;

  /**
   * 上下文超限自愈。返回 true = 本次已安排重置；false = 处在冷却期
   *（刚重置过仍超限，多半是单条内容过长，需要人看）。
   */
  // 函数体已搬到 src/bridge-recover-prompt-overflow.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recoverPromptOverflowImpl = null;
  function recoverPromptOverflow(...args) {
    if (!recoverPromptOverflowImpl) recoverPromptOverflowImpl = createRecoverPromptOverflow({ log: log, dropStickySession: scope.dropStickySession, retireSession: scope.retireSession, promptOverflowAt, PROMPT_OVERFLOW_COOLDOWN_MS , state: scope.state});
    return recoverPromptOverflowImpl(...args);
  }
  scope.recoverPromptOverflow = recoverPromptOverflow;

  /**
   * 轮换/退役前，把这一段的尾巴抄下来，交给下一个新会话的第一条提示词。
   *
   * 为什么必须抄（2026-10-30，老大反馈「家、私聊、群聊像三个人」）：
   *   群聊会话到龄（默认 2 小时）会 retire 重建，重建后旧对话**一点都不带**，
   *   于是她在群里表现成「刚聊完就忘」，而私聊一直记得 —— 三个场景记性不同，
   *   看起来就像三个人。轮换本身是省钱的（前缀成本），不能取消，
   *   但可以让新会话带着「上一段的尾巴」上手。
   *
   * 刻意做成**规则式摘要**（原文摘抄 + 截断），不调模型：
   *   轮换发生在唤醒链路里，多一次模型调用会把一条消息拖成十几秒；
   *   而且这里要的是「刚才聊到哪了」，逐条原文比二次生成的摘要更不容易失真。
   */
  // 2026-11-04 二次放大（老大：「昨天自动新建会话后失忆好多」）
  // 实测证据：state/social-v2.json 里 5 个会话的 carryOver **全是空的**——
  // 昨天凌晨 01:17/01:29/01:48/01:56/02:07 连续 5 次「压缩无效 → 静默换新会话」，
  // 抄下来的尾巴只活 12 小时，到今天中午就已经过期清掉了。
  // 于是「换新会话」= 直接断片，只剩一份 10-28 就没再更新的关系摘要。
  //   · TTL 12h → 72h：换新会话后的头三天仍然能接上话，不会过一夜就忘
  //   · 条数 30 → 60、字数 2500 → 6000：聊得密的时候 30 条只够十几分钟
  // 这都是提示词成本，不是模型调用，6000 字 ≈ 4K token，比一次压缩便宜得多。
  // 2026-11-12 三层注入收敛：轮换尾巴不再是「60 条老对话逐条原文」，只保留最近 12 条用于接话，
  // 更早的一律交给按天滚动摘要层（DSH 侧 memory-digest + 桥接侧 dsh-world-memory）。
  // 60 条 / 6000 字是 11-04 为「别断片」放的宽口径，与本次「老对话不完整进注入」的要求冲突。
  // 2026-11-17 老大要「记得更多」：12 条只够十几分钟的闲聊，换本子后经常接不上「刚才说到哪」。
  // 尾巴只在**换本子那一刻**抄一次、最多播 2 次，不是每轮成本，所以口径一路放宽
  // （具体条数/字数只看下方 CARRY_OVER_MAX_MSGS / CARRY_OVER_MAX_CHARS 两个常量，
  //  这里不再写死数字——11-04 的 30 条/6000 字、11-17、12-24、12-26 都改过，
  //  写死的历史数字只会误导下一个动阈值的人）；更早的仍然只进按天摘要，不整段回灌。
  const CARRY_OVER_TTL_MS = 72 * 60 * 60 * 1000; // 抄下来的尾巴最多留 72 小时
  // 2026-12-24：30 条 × 单条 120 字实测只抄到 848 字（私聊都是短句），新本子接手时
  // 只剩半小时的碎片 → 她表现为"失忆"。改成 60 条 / 单条 300 字，总量仍卡 6000 字：
  // 换本子那一刻才抄一次、最多播 2 次，不是每轮成本，放宽不增加每轮 token。
  const CARRY_OVER_MAX_MSGS = 60;                 // 只抄最后 60 条原文（三层里的「最近窗口」余量）
  // 2026-12-26：6000 → 18000。现场 private:<qq-id> 换本子时上下文 188064 token，
  // 旧口径只带走 6000 字（≈4K token），等于丢 98%；推理链、工具结果、看过的图
  // 全留在退役会话里而她没有任何工具能回读（QQ 文字有 qq_history 可查，是另一件事）。
  // 60 条 × 单条 300 字 = 18000 字是这只口袋的天然上限，不额外放宽条数。
  // 成本：仅换本子那一刻写一次、最多播 2 次，新本子起手从 ≈4K 涨到 ≈12K token；
  // 相对 188K 的原始体量仍是量级下降，但比 4K 多带了 3 倍的"刚才说到哪"。
  const CARRY_OVER_MAX_CHARS = 18000;             // 总字数上限（≈12K token；60 条全量不截断）
  const CARRY_OVER_MAX_CHARS_PER_MSG = 300;        // 单条截断字数（60 条 × 300 = 18000，与总上限对齐）
  // 2026-11-08：历史内容统一用「距今多久」标注，供换本子尾巴与长期记忆库共用。
  // 没有时间戳的脏数据宁可写「时间不详」，也不要不标——不标就会被当成刚刚发生。
  // 函数体已搬到 src/bridge-carryover.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let captureCarryOverBeforeRetireImpl = null;
  function captureCarryOverBeforeRetire(...args) {
    if (!captureCarryOverBeforeRetireImpl) captureCarryOverBeforeRetireImpl = createCaptureCarryOverBeforeRetire({ isMineMessage: isMineMessage, isSystemNotice: isSystemNotice, normalizeForRepeat: normalizeForRepeat, relativeAgeText: relativeAgeText, log: log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, CARRY_OVER_MAX_MSGS, CARRY_OVER_MAX_CHARS, CARRY_OVER_MAX_CHARS_PER_MSG });
    return captureCarryOverBeforeRetireImpl(...args);
  }

  /**
   * 把「上一次会话的尾巴」渲染成提示词片段（纯函数，方便单测）。
   *
   * @param {{at?:number,text?:string,count?:number,scope?:'group'|'private'}|null} carryOver
   * @param {number} now
   * @returns {string} 没有内容或已过期返回 ''
   */
  // 函数体已搬到 src/bridge-build-carry-over-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildCarryOverLineImpl = null;
  function buildCarryOverLine(...args) {
    if (!buildCarryOverLineImpl) buildCarryOverLineImpl = createBuildCarryOverLine({ CARRY_OVER_TTL_MS });
    return buildCarryOverLineImpl(...args);
  }
  scope.buildCarryOverLine = buildCarryOverLine;

  // 退役瞬间正在跑的回合手里还是旧令牌（令牌是回合开始时就注入进提示词的）。
  // 2026-11-04 实测：退役 → 换新 agentToken → 在途工具调用全被判「会话令牌无效」
  // （截图：「获取未读消息失败：未授权：智能体调用携带的会话令牌无效」），
  // 鱼只能空转一轮、白烧一次全量上下文，表现成「刚换本子就变傻」。
  //
  // 2026-11-04 二次修正（老大「好像新开了对话，所以这个失效了」）：
  //   ① 原来只给 5 分钟——DSH 里的会话不会 5 分钟内自然结束，用户过一会儿再说话就必挂；
  //   ② `retiredAgentTokens` 只存在内存里，**bridge 一重启全丢**，等于宽限期形同虚设
  //      （实测 02:31 重启后，02:27 之前下发的令牌全部立即失效）。
  // 现在：宽限 24 小时 + 落盘（state/agent-token-grace.json，重启不丢），
  // 并且仍然**只允许操作它原来那个 key**——跨会话提权这条界线没动。
  scope.retiredAgentTokens = scope.APP_STATE.session.retiredAgentTokens;
  const AGENT_TOKEN_GRACE_MS = 24 * 3600_000;
  // 2026-12-16：常量也要挂到 scope——白盒用例是按导入名断言的（AGENT_TOKEN_GRACE_MS === 24h），
  // 只留在函数作用域就成了 undefined，6 条宽限断言一起假红。
  scope.AGENT_TOKEN_GRACE_MS = AGENT_TOKEN_GRACE_MS;
  const AGENT_TOKEN_GRACE_PATH = path.join(scope.ROOT, 'state', 'agent-token-grace.json');

  // 函数体已搬到 src/bridge-save-agent-token-grace.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let saveAgentTokenGraceImpl = null;
  function saveAgentTokenGrace(...args) {
    if (!saveAgentTokenGraceImpl) saveAgentTokenGraceImpl = createSaveAgentTokenGrace({ fs: fs, log: log, retiredAgentTokens: scope.retiredAgentTokens, AGENT_TOKEN_GRACE_PATH });
    return saveAgentTokenGraceImpl(...args);
  }

  // 函数体已搬到 src/bridge-load-agent-token-grace.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let loadAgentTokenGraceImpl = null;
  function loadAgentTokenGrace(...args) {
    if (!loadAgentTokenGraceImpl) loadAgentTokenGraceImpl = createLoadAgentTokenGrace({ fs: fs, log: log, AGENT_TOKEN_GRACE_PATH, retiredAgentTokens: scope.retiredAgentTokens });
    return loadAgentTokenGraceImpl(...args);
  }
  loadAgentTokenGrace();

  /**
   * 旧令牌是否还在宽限期内。
   * @param token 调用方带来的 x-agent-token
   * @param canonicalKey 需要绑定的会话（null/undefined = 只判是否还没过期）
   * @param nowMs 便于测试注入时间
   */
  // 函数体已搬到 src/bridge-agent-token-in-grace.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let agentTokenInGraceImpl = null;
  function agentTokenInGrace(...args) {
    if (!agentTokenInGraceImpl) agentTokenInGraceImpl = createAgentTokenInGrace({ retiredAgentTokens: scope.retiredAgentTokens });
    return agentTokenInGraceImpl(...args);
  }
  scope.agentTokenInGrace = agentTokenInGrace;

  /** 给被换下来的会话标题补「（旧）」，让它在归档前不再和新会话同名。 */
  // 函数体已搬到 src/bridge-mark-retired-session-title.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let markRetiredSessionTitleImpl = null;
  async function markRetiredSessionTitle(...args) {
    if (!markRetiredSessionTitleImpl) markRetiredSessionTitleImpl = createMarkRetiredSessionTitle({ log: log, api: scope.api , state: scope.state, withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS});
    return markRetiredSessionTitleImpl(...args);
  }
  scope.markRetiredSessionTitle = markRetiredSessionTitle;

  // 函数体已搬到 src/bridge-session-retire.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let retireSessionImpl = null;
  function retireSession(...args) {
    if (!retireSessionImpl) retireSessionImpl = createRetireSession({ keyContextCache: keyContextCache, collectors: collectors, modelAppliedSessions: modelAppliedSessions, sessionOnVisionModel: sessionOnVisionModel, sessionStickyVision: sessionStickyVision, pending: pending, crypto: crypto, log: log, captureCarryOverBeforeRetire, markTurnVoided: scope.markTurnVoided, forgetConversationCaches, markRetiredSessionTitle: scope.markRetiredSessionTitle, cancelPendingEntry: scope.cancelPendingEntry, clearSocialV2Timers: scope.clearSocialV2Timers, cancelSocialTimers: scope.cancelSocialTimers, disarmPendingWakeLease: scope.disarmPendingWakeLease, dropPendingWakeKey: scope.dropPendingWakeKey, saveAgentTokenGrace, saveSocialV2State: scope.saveSocialV2State, stopRetiredSessionWork: scope.stopRetiredSessionWork, sessionBornAtMap: scope.sessionBornAtMap, pendingRetireKeys: scope.pendingRetireKeys, sessionCreateAttemptAt: scope.sessionCreateAttemptAt, reverse: scope.reverse, sessionModels: scope.sessionModels, sendToolSucceededSessions: scope.sendToolSucceededSessions, restoredDeliveredTurns: scope.restoredDeliveredTurns, pendingSendToolCalls: scope.pendingSendToolCalls, v2TurnStartAt: scope.v2TurnStartAt, turnLeaseNoted: scope.turnLeaseNoted, toolCallNames: scope.toolCallNames, social: scope.social, api: scope.api, socialV2: scope.socialV2, retiredAgentTokens: scope.retiredAgentTokens, AGENT_TOKEN_GRACE_MS, rememberAgentToken: scope.rememberAgentToken, saveState: scope.saveState, getState: () => scope.state , getPending: () => pending });
    return retireSessionImpl(...args);
  }
  scope.retireSession = retireSession;

  // 函数体已搬到 src/bridge-reconcile-session-policies.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.reconcileSessionPoliciesImpl = null;
  // reconcileSessionPolicies 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  let flushingQueue = false;
  let flushQueueAgain = false;
  // 2026-12-17 01:40：deliverPrompt 必须用代理取，不能用 scope.deliverPrompt 的值。
  // 本行（615）执行时 scope.deliverPrompt 还是 undefined —— 真正的赋值在下面 726 行
  // `scope.deliverPrompt = deliverPrompt`，而 bridge-stage-14 的声明区又把它清成 undefined。
  // 按值传的后果：离线队列补投时 `deliverPrompt(key, ...)` 直接抛
  // `deliverPrompt is not a function`，群聊补投 100% 失败、消息留在队列里反复重试 60 秒。
  scope.flushQueue = createFlushQueue({ cfg: scope.cfg, currentMode: scope.currentMode, deliverPrompt: (...args) => scope.deliverPrompt(...args), getSocialV2State: scope.getSocialV2State, isStaleWakeAfterReceipt: isStaleWakeAfterReceipt, log: log, modeAllowed: modeAllowed, queueRetries, queued: queued, getFlushQueueAgain: () => flushQueueAgain, setFlushQueueAgain: (v) => { flushQueueAgain = v; }, getFlushingQueue: () => flushingQueue, setFlushingQueue: (v) => { flushingQueue = v; } });
  // ── DSH 健康判定（2026-11-22 根修；对应控制台待办 20261122-155729-yehr）───────
  //
  // 15:30 那次的现场形态：某个端口 LISTENING 但 connect 被拒；另几个能 TCP 连上
  // 却在 1.5s 内一个 HTTP 字节都不回；同时 resolveDshApiPort 返回 null ——
  // 桥接的 5 秒轮询**既发现不了"恢复"也发现不了"真死"**，6 条唤醒在队列里堆了 25 分钟，
  // 日志里只有一句「DSH 不可用（重启中？）」。
  //
  // 原实现有三个缺陷，逐条堵：
  //   ① `await api.settings.describe({})` 没有自身上限。它继承客户端的 30s，而轮询间隔只有 5s，
  //      一次卡住就和后面几次连成一片 —— 谁也说不清 DSH 此刻到底什么状态。
  //   ② 没有重叠保护。①一旦发生，每 5 秒再压一个进去，几十个并发请求同时悬着。
  //   ③ 失败后不区分状态。「进程没了」「进程在但服务不应答」「服务层报错」三种情况
  //      在日志里长得一模一样，人只能靠猜，最后都是手动重启。
  //
  // 判据用三态而不是两态（沿用 live-check.mjs 的结论：两态会把"慢"和"死"报成同一种颜色）：
  //   closed  = TCP 都连不上     → 进程没了，交给 dsh-guard 拉起，**不告警**（正常重启就是这个形态）；
  //   silent  = TCP 连上但 HTTP 在 2s 内一个字节不回 → **僵死**，这才是需要人拍板的形态；
  //   alive   = HTTP 有响应但 settings.describe 仍旧失败 → 服务层/鉴权问题，日志带原文。
  scope.DSH_PROBE_TIMEOUT_MS = 6000;  // 探针自身上限，必须小于任何业务超时
  scope.DSH_PORT_PROBE_MS = 2000;     // 端口活性探测：等 HTTP 首字节的上限
  scope.DSH_STALL_AFTER = 6;          // 连续 6 次 ≈ 30s 才升级，避开冷启动的正常抖动
  scope.dshProbeInFlight = false;
  scope.dshFailStreak = 0;
  scope.dshFailSince = 0;
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function startSnowlumaWatch(...args) {
    if (!scope.startSnowlumaWatchImpl) scope.startSnowlumaWatchImpl = createStartSnowlumaWatch({ pollSnowlumaStatus: scope.pollSnowlumaStatus, reportSnowlumaHealth: scope.reportSnowlumaHealth, SNOWLUMA_STATUS_POLL_MS: scope.SNOWLUMA_STATUS_POLL_MS, getSnowlumaWatchStarted: () => scope.snowlumaWatchStarted, setSnowlumaWatchStarted: (v) => { scope.snowlumaWatchStarted = v; }});
    return scope.startSnowlumaWatchImpl(...args);
  }
  scope.startSnowlumaWatch = startSnowlumaWatch;
function isCapacityErrorMsg(message) {
    const s = String(message ?? '');
    // 码道并发槽位占满也走「容量类」通道：这样主对话与静默回合都会排一次自动重试，
    // 而不是掉进静默分支白丢一轮（见 CODEARTS_CONCURRENCY_RE 的注释）。
    return scope.CAPACITY_ERROR_RE.test(s) || scope.CODEARTS_CONCURRENCY_RE.test(s);
  }
  scope.isCapacityErrorMsg = isCapacityErrorMsg;
function isTierQuotaExhausted(...args) {
    if (!scope.isTierQuotaExhaustedImpl) scope.isTierQuotaExhaustedImpl = createIsTierQuotaExhausted({ isUpstreamBillingWall: isUpstreamBillingWall, TIER_TRANSPORT_RE: scope.TIER_TRANSPORT_RE, TIER_QUOTA_RE: scope.TIER_QUOTA_RE });
    return scope.isTierQuotaExhaustedImpl(...args);
  }
  scope.isTierQuotaExhausted = isTierQuotaExhausted;
function isTierThrottled(msg) {
    const s = String(msg ?? '');
    if (scope.TIER_TRANSPORT_RE.test(s)) return false;
    if (scope.TIER_QUOTA_RE.test(s)) return false;
    return scope.TIER_THROTTLE_RE.test(s);
  }
  scope.isTierThrottled = isTierThrottled;
function isTierHardFail(...args) {
    if (!scope.isTierHardFailImpl) scope.isTierHardFailImpl = createIsTierHardFail({ isUpstreamBillingWall: isUpstreamBillingWall, TIER_TRANSPORT_RE: scope.TIER_TRANSPORT_RE, TIER_QUOTA_RE: scope.TIER_QUOTA_RE, TIER_CONTENT_REFUSAL_RE: scope.TIER_CONTENT_REFUSAL_RE, TIER_HARD_RE: scope.TIER_HARD_RE });
    return scope.isTierHardFailImpl(...args);
  }
  scope.isTierHardFail = isTierHardFail;
function isAccountGatedTier(msg) {
    return scope.TIER_ACCOUNT_GATE_RE.test(String(msg ?? ''));
  }
  scope.isAccountGatedTier = isAccountGatedTier;
function handleModelFailure(...args) {
    if (!scope.handleModelFailureImpl) scope.handleModelFailureImpl = createHandleModelFailure({ isDailyQuotaError: isDailyQuotaError, sessionModelCache: sessionModelCache, logThrottled: logThrottled, noteTierFailure: noteTierFailure, modelChainCapFails: modelChainCapFails, modelChainCursor: modelChainCursor, modelAppliedSessions: modelAppliedSessions, codeartsConcurrencyWaits: codeartsConcurrencyWaits, familyOfProvider: familyOfProvider, isUpstreamRateLimit: isUpstreamRateLimit, cooldownFamilyTargets: cooldownFamilyTargets, nextTierOutsideFamily: nextTierOutsideFamily, log: log, modelTierQuarantine: modelTierQuarantine, nextMidnightTs: nextMidnightTs, quarantineProvider: quarantineProvider, tierHealth: tierHealth, shouldReactToTierFailure: shouldReactToTierFailure, pauseModelUntilTomorrow: scope.pauseModelUntilTomorrow, resolveModelChain: scope.resolveModelChain, modelChainIndexOf: scope.modelChainIndexOf, attributeFailureTier: scope.attributeFailureTier, isTierQuotaExhausted: scope.isTierQuotaExhausted, isContentRefusal: scope.isContentRefusal, isImageModalityReject: scope.isImageModalityReject, isTransportFailure: scope.isTransportFailure, isAccountGatedTier: scope.isAccountGatedTier, isUpstreamConnFailure: scope.isUpstreamConnFailure, recordTierOutcome: scope.recordTierOutcome, isTierThrottled: scope.isTierThrottled, isTierHardFail: scope.isTierHardFail, isModelRouteErrorMsg: scope.isModelRouteErrorMsg, parkOnAllFailed: scope.parkOnAllFailed, ensureChatModel: scope.ensureChatModel, coolDownTier: scope.coolDownTier, isCapacityErrorMsg: scope.isCapacityErrorMsg, isCodeArtsConcurrency: scope.isCodeArtsConcurrency, isUpstreamSoftFailMsg: scope.isUpstreamSoftFailMsg, modelSeesImages: scope.modelSeesImages, resolveQuarantineScope: scope.resolveQuarantineScope, chainPolicy: scope.chainPolicy, adaptiveRegulateCfg: scope.adaptiveRegulateCfg, recentBadCount: scope.recentBadCount, noteReactiveFailure: scope.noteReactiveFailure, otherFailureKeysOf: scope.otherFailureKeysOf, resolveSessionModel: scope.resolveSessionModel, SESSION_MODEL_CACHE_TTL_MS: scope.SESSION_MODEL_CACHE_TTL_MS, handleQuotaExhausted: scope.handleQuotaExhausted, softFailStreak: scope.softFailStreak, VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS , advanceModelChain: scope.advanceModelChain, saveModelChainState: scope.saveModelChainState, quarantineTier: scope.quarantineTier, smartRegulate: scope.smartRegulate, noteRaccoonRisk: raccoonRiskNoteFailure });
    return scope.handleModelFailureImpl(...args);
  }
  scope.handleModelFailure = handleModelFailure;
function cancelSocialTimers(key) {
    const timers = scope.social.pendingTimers.get(key);
    if (!timers) return;
    for (const t of timers) clearTimeout(t);
    scope.social.pendingTimers.delete(key);
  }
  scope.cancelSocialTimers = cancelSocialTimers;
function deliverPrompt(key, promptText, opts = {}) {
    return new Promise((resolve, reject) => {
      let entry = scope.promptQueues.get(key);
      if (!entry) {
        entry = { queue: [], running: false };
        scope.promptQueues.set(key, entry);
      }
      entry.queue.push({ promptText, opts, resolve, reject });
      scope.processPromptQueue(key);
    });
  }
  scope.deliverPrompt = deliverPrompt;
function isConversationBusyV2(...args) {
    if (!scope.isConversationBusyV2Impl) scope.isConversationBusyV2Impl = createIsConversationBusyV2({ collectors: collectors, log: log, isWaitBusyV2: scope.isWaitBusyV2, forceBreakStuckTurn: scope.forceBreakStuckTurn, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeSince: scope.pendingWakeSince, PENDING_WAKE_STUCK_MS: scope.PENDING_WAKE_STUCK_MS, promptQueues: scope.promptQueues, v2TurnStartAt: scope.v2TurnStartAt, TURN_BUSY_LEASE_MS: scope.TURN_BUSY_LEASE_MS, TURN_HARD_LIMIT_MS: scope.TURN_HARD_LIMIT_MS, turnLastEventAt: scope.turnLastEventAt, TURN_EVENT_IDLE_BREAK_MS: scope.TURN_EVENT_IDLE_BREAK_MS, turnLeaseNoted: scope.turnLeaseNoted , state: scope.state, getState: () => scope.state });
    return scope.isConversationBusyV2Impl(...args);
  }
  scope.isConversationBusyV2 = isConversationBusyV2;
function clearSocialV2Timers(...args) {
    if (!scope.clearSocialV2TimersImpl) scope.clearSocialV2TimersImpl = createClearSocialV2Timers({ socialV2: scope.socialV2 });
    return scope.clearSocialV2TimersImpl(...args);
  }
  scope.clearSocialV2Timers = clearSocialV2Timers;
async function cancelPendingEntry(...args) {
    if (!scope.cancelPendingEntryImpl) scope.cancelPendingEntryImpl = createCancelPendingEntry({ log: log, api: scope.api , withTimeout: scope.withTimeout});
    return scope.cancelPendingEntryImpl(...args);
  }
  scope.cancelPendingEntry = cancelPendingEntry;
function replayPendingWakeReasonsV2(key, opts) {
    return scope.getMemoryDomain().replayPendingWakeReasonsV2(key, opts);
  }
  scope.replayPendingWakeReasonsV2 = replayPendingWakeReasonsV2;

  return false;
}
