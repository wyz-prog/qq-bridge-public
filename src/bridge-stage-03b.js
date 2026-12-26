import { createLogSessionPickShadow } from './bridge-log-session-pick-shadow.js';
import { default as fs } from 'node:fs';
import { default as path } from 'node:path';
import { createPickBiggerWindowTier } from './bridge-pick-bigger-window-tier.js';
import { modelTierFailAt, modelChainCursor, modelChainDemotedAt, modelAppliedSessions, tierHealth, windowShrinkRotatedAt, pendingRotateOnTurnStart, compactionRotatedAt, sessionModelCache, sessionOnVisionModel, sessionModelReadCache, sessionStickyVision, groupAtMembersCache, groupMemberNameCache, initialPrompts } from './bridge-state.js';
import { createRecoverSwitchCompactionFailure } from './bridge-recover-switch-compaction-failure.js';
import { log, logThrottled } from './bridge-log.js';
import { createPickDowngradeTier } from './bridge-pick-downgrade-tier.js';
import { createRotateForWindowShrink } from './bridge-rotate-for-window-shrink.js';
import { createCompactionGuardCfg } from './bridge-compaction-guard-cfg.js';
import { createLoadCompactionPolicies } from './bridge-load-compaction-policies.js';
import { default as os } from 'node:os';
import { createCompactionTriggerTokens } from './bridge-compaction-trigger-tokens.js';
import { createLastRoutedModel } from './bridge-last-routed-model.js';
import { createChainContextRoom } from './bridge-chain-context-room.js';
import { createScheduleSessionRotateBeforeCompaction } from './bridge-schedule-session-rotate-before-compaction.js';
import { createMaybeRotateBeforeCompaction } from './bridge-maybe-rotate-before-compaction.js';
import { createChainAdvance } from './bridge-chain-advance.js';
import { createQuotaExhaustedHandler } from './bridge-quota-exhausted.js';
import { createMaybeRestoreModelChain } from './bridge-maybe-restore-model-chain.js';
import { createEnsureTurnModel } from './bridge-ensure-turn-model.js';
import { writeAppliedBaseline, reportSocialV2FieldGap } from './bridge-islands-peel-1.js';
import { unwrap } from './dsh/dsh-client.js';
import { createVisionPicker } from './bridge-vision-picker.js';
import { createVisionWrapperApplier } from './bridge-vision-wrapper.js';
import { createModelApplier } from './bridge-model-applier.js';
import { createSyncRoomTokenFile } from './bridge-sync-room-token-file.js';
import { createProcessPromptQueue } from './bridge-process-prompt-queue.js';
import { createRoleHintForMode } from './bridge-role-hint-for-mode.js';
import { selectRoleText } from './role-card.js';
import { truncateText } from './md-to-plain.js';
import { buildConstitutionBlock, resolveConstitutionConfig } from './constitution-lib.js';
import { createApplySessionTitle } from './bridge-apply-session-title.js';
import { createListGroupMembersForAt } from './bridge-list-group-members-for-at.js';
import { createPruneGroupMemberNameCache } from './bridge-prune-group-member-name-cache.js';
import { createSaveInitialPrompts } from './bridge-save-initial-prompts.js';
import { createRoomTokenKeys } from './bridge-room-token-keys.js';
import { createRoomTokenBlock } from './bridge-room-token-block.js';
import { createRoleRawContent } from './bridge-role-raw-content.js';
import { sanitizeRoleName } from './text/text-guards.js';
import { createWriteSessionTitleCache } from './bridge-write-session-title-cache.js';
import { createFetchPeerDisplayName } from './bridge-fetch-peer-display-name.js';
// 阶段函数：runStage03b（原 D:/qq-bridge-split/src/bridge-stage-03.js L620~L1175，共 556 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage03b(__ctx) {
  const { scope } = __ctx;
let logSessionPickShadowImpl = null;
  function logSessionPickShadow(...args) {
    if (!logSessionPickShadowImpl) logSessionPickShadowImpl = createLogSessionPickShadow({ fs: fs, path: path, cfg: scope.cfg , STATE_DIR: scope.STATE_DIR});
    return logSessionPickShadowImpl(...args);
  }
  scope.logSessionPickShadow = logSessionPickShadow;

  /** 撞限流时把有效频率压到 1/4，与并发收紧同生命周期。 */
  // 函数体已搬到 src/bridge-tighten-chain-rate.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tightenChainRateImpl = null;
  // tightenChainRate 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 某档此刻允许几路并发：自适应惩罚 > 显式配置 > 全局默认。 */
  // 函数体已搬到 src/bridge-tier-concurrency-limit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tierConcurrencyLimitImpl = null;
  // tierConcurrencyLimit 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * provider 级并发上限（2026-11-07）：同一个账号下的所有档共用一条并发通道。
   * 智谱免费档是**账户级** 2 路（1302 = 您的账户已达到速率限制），而档位级各给 2 路
   * × 两个 flash 档 = 4 路，私聊 + 群聊一起跑必撞。这里补上账户维度。
   * 没配置的 provider 返回 0 =「不设上限」——不知道对方限额就别瞎限。
   */
  // 函数体已搬到 src/bridge-provider-concurrency-limit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.providerConcurrencyLimitImpl = null;
  // providerConcurrencyLimit 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 当前各 provider 被多少个「正在跑回合」的会话占着。 */
  // 函数体已搬到 src/bridge-provider-load-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.providerLoadSnapshotImpl = null;
  // providerLoadSnapshot 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 撞「账户级」限流 → 整个 provider 按比例收紧（保留 1/4，最少 1 路）。只对已配置上限的 provider 生效。 */
  // 函数体已搬到 src/bridge-tighten-provider-concurrency.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tightenProviderConcurrencyImpl = null;
  // tightenProviderConcurrency 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 撞限流 → 把这一档的有效并发按比例收紧（保留 1/4，最少 1 路），冷却期内不再往它上面堆会话。 */
  // 函数体已搬到 src/bridge-tighten-tier-concurrency.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tightenTierConcurrencyImpl = null;
  // tightenTierConcurrency 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 当前各档被多少个「正在跑回合」的会话占着。只读，不调用 resolveSessionModel（防递归）。 */
  // 函数体已搬到 src/bridge-tier-load-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tierLoadSnapshotImpl = null;
  // tierLoadSnapshot 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 选档后的最后一道闸：目标档已经满载就顺延到链上第一个还有空位的档。
   * 返回最终下标；整条链都满/不可用则原样返回（不假装有位置）。
   */
  // 函数体已搬到 src/bridge-avoid-saturated-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.avoidSaturatedTierImpl = null;
  // avoidSaturatedTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 给 /api/model-health 与诊断脚本看的并发视图。 */
  // 函数体已搬到 src/bridge-concurrency-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.concurrencySnapshotImpl = null;
  // concurrencySnapshot 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 「这一档现在还能不能被选」的权威清单（2026-11-24）。
   *
   * 为什么要单独出这个端点、不让消费方自己读 concurrency：
   * 「选不了」有三种完全不同的成因，散在三处状态里——
   *   ① blocked：隔离/冷却（isTierBlocked）→ 选了立刻 model-unavailable；
   *   ② tier-full：本档 inUse >= 档位上限 → 选了要排队/被顺延；
   *   ③ provider-full：同厂其它档把账户并发吃满（如码道 2 路被群聊占光）→
   *      本档名义 inUse 0、看着有空位，实际进不去。这是最容易被漏判的一种。
   * 只按 ② 做禁用会漏掉 ①③，下拉就会「显示可选、点了报错」，比不隐藏更糟。
   *
   * 只读：不触发探针、不动光标、不发任何外部请求、不写任何文件。
   * **调度侧不看这里**——avoidSaturatedTier 仍是唯一执行者，本函数只负责如实描述，
   * 防止「看板口径」和「选档口径」各算一套。
   */
  // 桌面侧（DSH 插件 model-picker-auto v0.2+）回传的实时状态。
  // 为什么需要：`tierLoadSnapshot()` 只数**桥接自己的**回合，用户在桌面开两个会话跑着，
  // 桥接视角 inUse=0 → 判「可选」→ 下拉照常显示 → 选进去才发现排队。这是整条链上
  // 唯一会**误报为可选**的路径（其余都是误报不可选，无害）。
  // 新鲜度：插件只在有活动（流开始/结束、目录被读）时写盘，所以「文件旧」≈「桌面闲着」，
  // 旧文件里的 in-flight 一律不信，否则一次异常退出会让某档永远显示满。
  scope.DESKTOP_PICKER_STATUS_PATH = path.join(scope.STATE_DIR, 'model-picker-desktop.json');
  scope.DESKTOP_PICKER_FRESH_MS = 180_000;
  // 函数体已搬到 src/bridge-desktop-picker-status.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.desktopPickerStatusImpl = null;
  // desktopPickerStatus 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-model-picker-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.modelPickerSnapshotImpl = null;
  // modelPickerSnapshot 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 窗口感知降级（2026-11-02）──────────────────────────────────────────────
  // 事故：群聊从 longcat（1M）掉到 zhipu（128K）后一直 1261「Prompt exceeds max length」，
  // 连重建会话都救不回来——因为装不下的不是"这一轮聊了什么"，而是模型窗口本身。
  // 降级链上各家窗口差好几倍，盲降就是往更小的窗口里塞同样的历史，越降越爆。
  // 所以 1261 时先问一句：链上还有窗口更大的档吗？有就升回去，没有再谈压缩。
  // modelWindowOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.KEY_CONTEXT_CACHE_TTL_MS = 6 * 3600_000;

  // 函数体已搬到 src/bridge-current-context-tokens.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.currentContextTokensImpl = null;
  // currentContextTokens 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-pick-bigger-window-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pickBiggerWindowTierImpl = null;
  function pickBiggerWindowTier(...args) {
    if (!pickBiggerWindowTierImpl) pickBiggerWindowTierImpl = createPickBiggerWindowTier({ modelTierFailAt: modelTierFailAt, resolveModelChain: scope.resolveModelChain, modelChainIndexOf: scope.modelChainIndexOf, modelWindowOf: scope.modelWindowOf, isTierBlocked: scope.isTierBlocked, MODEL_CHAIN_RESTORE_MS: scope.MODEL_CHAIN_RESTORE_MS });
    return pickBiggerWindowTierImpl(...args);
  }
  scope.pickBiggerWindowTier = pickBiggerWindowTier;

  // ── 切档被压缩守卫拦下（SWITCH_COMPACTION_RECOVER，2026-11-12 23:55）──────
  // 症状（DSH 原文，群里显示成「本轮运行失败」）：
  //   Cannot switch to hfapi/deepseek-v4.1-flash: context compaction failed:
  //   summary is not smaller than the shadowed content (1366 estimated framed tokens >= 756).
  //   The previous request model is preserved; retry or select a model with a larger context window.
  // 语义：上下文比**目标档窗口**多出 756 token，DSH 切档前先压一次上下文；但摘要器
  //   （compaction-basic → housekeeping 链）写出来的摘要 1366 token，比要砍掉的那 756 token
  //   还长，于是「压缩无效」被否决 → 切档失败 → 整轮直接结束。
  // 为什么必须换窗口而不是重试：目标档 131K、溢出量几百 token，而结构化摘要的最小产出
  //   恒在 1K token 以上 —— 这个组合**必败**，且 DSH 把目标档记成 pending 选模，
  //   下一次唤醒会再撞一次（实测 23:46:07/23:46:36/23:46:54/23:50:40 连着四次）。
  // 处置：按 1261 同口径升到**窗口更大的档**（1M 档不需要压缩），光标钉在那里并强制
  //   重新 apply，本轮再排一次重试。与 COMPACTION_ATTR_FIX 一致：不隔离任何档。
  // 函数体已搬到 src/bridge-recover-switch-compaction-failure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recoverSwitchCompactionFailureImpl = null;
  function recoverSwitchCompactionFailure(...args) {
    if (!recoverSwitchCompactionFailureImpl) recoverSwitchCompactionFailureImpl = createRecoverSwitchCompactionFailure({ modelTierFailAt: modelTierFailAt, modelChainCursor: modelChainCursor, modelChainDemotedAt: modelChainDemotedAt, modelAppliedSessions: modelAppliedSessions, log: log, logThrottled: logThrottled, currentContextTokens: scope.currentContextTokens, pickBiggerWindowTier: scope.pickBiggerWindowTier, clampKindCeiling: scope.clampKindCeiling, resolveModelChain: scope.resolveModelChain, ensureChatModel: scope.ensureChatModel, scheduleCapacityRetry: scope.scheduleCapacityRetry, recoverPromptOverflow: scope.recoverPromptOverflow , saveModelChainState: scope.saveModelChainState, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return recoverSwitchCompactionFailureImpl(...args);
  }
  scope.recoverSwitchCompactionFailure = recoverSwitchCompactionFailure;

  // ── 降级选档（2026-11-04，窗口感知）──────────────────────────────────────
  // 规则优先级：
  //   ① 窗口装得下当前上下文（win ≥ ctx × contextPreferRatio）→ 取链上最靠前的
  //      （同等条件下优先探针说 ok 的）
  //   ② 一个都装不下 → 取窗口**最大**的那个（压缩幅度最小）
  // 为什么不能用「往后第一个未隔离的档」：链上窗口差好几倍，36 万上下文掉进 13 万档
  // 就是老大说的「一下子就满了」。
  // 函数体已搬到 src/bridge-pick-downgrade-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pickDowngradeTierImpl = null;
  function pickDowngradeTier(...args) {
    if (!pickDowngradeTierImpl) pickDowngradeTierImpl = createPickDowngradeTier({ tierHealth: tierHealth, chainPolicy: scope.chainPolicy, tierLoadSnapshot: scope.tierLoadSnapshot, providerLoadSnapshot: scope.providerLoadSnapshot, isTierBlocked: scope.isTierBlocked, tierProbe: scope.tierProbe, recentBadCount: scope.recentBadCount, tierConcurrencyLimit: scope.tierConcurrencyLimit, providerConcurrencyLimit: scope.providerConcurrencyLimit, modelWindowOf: scope.modelWindowOf, HEALTH_UPGRADE_BLOCK_MS: scope.HEALTH_UPGRADE_BLOCK_MS });
    return pickDowngradeTierImpl(...args);
  }
  // 局部函数之前只传给 chain-advance，漏挂 scope → 白盒 h.pickDowngradeTier 取不到
  // （test-modelchain-policy 210 行 `pickDowngradeTier is not a function`）。懒装配引用，无副作用。
  scope.pickDowngradeTier = pickDowngradeTier;

  // 函数体已搬到 src/bridge-rotate-for-window-shrink.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let rotateForWindowShrinkImpl = null;
  function rotateForWindowShrink(...args) {
    if (!rotateForWindowShrinkImpl) rotateForWindowShrinkImpl = createRotateForWindowShrink({ windowShrinkRotatedAt: windowShrinkRotatedAt, logThrottled: logThrottled, log: log, dropStickySession: scope.dropStickySession, retireSession: scope.retireSession , state: scope.state, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; }});
    return rotateForWindowShrinkImpl(...args);
  }

  // ── 压缩规避：在 DSH 触发压缩**之前**先换本子（2026-11-05）────────────────
  //
  // 为什么不让 DSH 压：
  //   · 摘要模型是免费档 zhipu/glm-4.5-flash。2026-11-05 00:50 实测：**一个 200 token
  //     的摘要请求要 20-28 秒**（两次 22.4s / 20.3s），并发一上来就 429 1305。
  //   · compactions.jsonl 最近 1h：9 次压缩 4 次失败，全是 429；失败后 DSH 每 60 秒
  //     重试一次，一个回合能被拖 4 分钟，还白烧 4 个请求（老大说的「请求浪费」）。
  //   · 一次压缩要把 60-80K 上下文整个发给摘要模型；换新本子只要几千 token 的
  //     bootstrap + carryOver 尾巴。**换本子比压缩便宜一个数量级**，还不会 429。
  //
  // 判据完全是本地的：拿会话当前档位的窗口 × DSH 配置里的 thresholdRatio 算出
  // 「DSH 会在多少 token 时压缩」，到 90% 就先换。读不到策略就什么都不做（不猜）。
  const COMPACTION_GUARD_DEFAULTS = Object.freeze({
    enabled: true,
    ratio: 0.9,              // 到 DSH 触发点的这个比例就先换（0.9 = 留一成余量）
    minContext: 20000,       // 太小的会话压一下也没几个 token，别折腾
    minIntervalMs: 20 * 60_000, // 同一会话 20 分钟内只换一次，防抖
    includePrivate: false,   // 私聊上下文 = 关系连续性，默认不主动换（群里换本子代价小）
  });
  // 函数体已搬到 src/bridge-compaction-guard-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let compactionGuardCfgImpl = null;
  function compactionGuardCfg(...args) {
    if (!compactionGuardCfgImpl) compactionGuardCfgImpl = createCompactionGuardCfg({ cfg: scope.cfg, COMPACTION_GUARD_DEFAULTS });
    return compactionGuardCfgImpl(...args);
  }
  scope.compactionGuardCfg = compactionGuardCfg;

  // 解析 DSH 的压缩策略（provider/model -> thresholdRatio）。5 分钟缓存一次。
  let compactionPolicyCache = null;
  // 函数体已搬到 src/bridge-load-compaction-policies.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let loadCompactionPoliciesImpl = null;
  function loadCompactionPolicies(...args) {
    if (!loadCompactionPoliciesImpl) loadCompactionPoliciesImpl = createLoadCompactionPolicies({ path: path, os: os, fs: fs, getCompactionPolicyCache: () => compactionPolicyCache, setCompactionPolicyCache: (v) => { compactionPolicyCache = v; } });
    return loadCompactionPoliciesImpl(...args);
  }

  /** 这个会话在 DSH 眼里多少 token 会触发压缩？算不出来返回 0。 */
  // 函数体已搬到 src/bridge-compaction-trigger-tokens.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let compactionTriggerTokensImpl = null;
  function compactionTriggerTokens(...args) {
    if (!compactionTriggerTokensImpl) compactionTriggerTokensImpl = createCompactionTriggerTokens({ loadCompactionPolicies, lastRoutedModel, modelWindowOf: scope.modelWindowOf, sessionModels: scope.sessionModels, sessionModelCache });
    return compactionTriggerTokensImpl(...args);
  }
  scope.compactionTriggerTokens = compactionTriggerTokens;

  /** 账本里这个 key 最近一步实际用的 provider/model（没有则 null）。 */
  // 函数体已搬到 src/bridge-last-routed-model.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let lastRoutedModelImpl = null;
  function lastRoutedModel(...args) {
    if (!lastRoutedModelImpl) lastRoutedModelImpl = createLastRoutedModel({ tokenLedger: scope.tokenLedger });
    return lastRoutedModelImpl(...args);
  }

  const HARD_ROTATE_MIN_GAP_MS = 60_000; // 硬上限换本子的最小间隔：只防「换了也没变小」的死循环
  /**
   * 当前链上「装得下 ctx 的档」还剩几个。
   * 判定口径与 pickDowngradeTier 完全一致：win ≥ ctx × contextPreferRatio。
   * 为什么要有：链上可用档数才是真正的容错空间，窗口和上下文谁大谁小是过程指标。
   */
  // 函数体已搬到 src/bridge-chain-context-room.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let chainContextRoomImpl = null;
  function chainContextRoom(...args) {
    if (!chainContextRoomImpl) chainContextRoomImpl = createChainContextRoom({ resolveModelChain: scope.resolveModelChain, chainPolicy: scope.chainPolicy, modelWindowOf: scope.modelWindowOf });
    return chainContextRoomImpl(...args);
  }

  /** 换本子的实际动作：延后到本批事件处理完再退役（此刻正在 turn/end 分发里）。 */
  // 函数体已搬到 src/bridge-schedule-session-rotate-before-compaction.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleSessionRotateBeforeCompactionImpl = null;
  function scheduleSessionRotateBeforeCompaction(...args) {
    if (!scheduleSessionRotateBeforeCompactionImpl) scheduleSessionRotateBeforeCompactionImpl = createScheduleSessionRotateBeforeCompaction({ log: log, dropStickySession: scope.dropStickySession, retireSession: scope.retireSession , state: scope.state, modelSelectionEpoch: scope.modelSelectionEpoch, getModelSelectionEpoch: () => scope.modelSelectionEpoch, setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; }});
    return scheduleSessionRotateBeforeCompactionImpl(...args);
  }
  scope.scheduleSessionRotateBeforeCompaction = scheduleSessionRotateBeforeCompaction;

  // 函数体已搬到 src/bridge-maybe-rotate-before-compaction.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let maybeRotateBeforeCompactionImpl = null;
  function maybeRotateBeforeCompaction(...args) {
    if (!maybeRotateBeforeCompactionImpl) maybeRotateBeforeCompactionImpl = createMaybeRotateBeforeCompaction({ pendingRotateOnTurnStart: pendingRotateOnTurnStart, logThrottled: logThrottled, compactionRotatedAt: compactionRotatedAt, compactionGuardCfg: scope.compactionGuardCfg, currentContextTokens: scope.currentContextTokens, chainContextRoom, scheduleSessionRotateBeforeCompaction: scope.scheduleSessionRotateBeforeCompaction, chainPolicy: scope.chainPolicy, compactionTriggerTokens: scope.compactionTriggerTokens, reverse: scope.reverse, emptyTurnRetryCount: scope.emptyTurnRetryCount, HARD_ROTATE_MIN_GAP_MS });
    return maybeRotateBeforeCompactionImpl(...args);
  }
  scope.maybeRotateBeforeCompaction = maybeRotateBeforeCompaction;

  // ── 链尾破尾回绕（2026-11-08）──────────────────────────────────────────────
  // 旧逻辑「降级只能往后」对完整链（私聊）是硬规则：光标一旦滑到链尾，后面没有了，
  // 直接判「全链不可用」→ park 5/10/20 分钟 → 期间所有唤醒被 modelFailureCooldown 拒掉，
  // 老大看到的就是「私聊不理人」。2026-11-08 00:05:39 实测：光标在 [7] hfapi/glm-5.3-flash，
  // 而 [1] zhipu/glm-4.7-flash 连两次 ok、[6] bailian 探针 ok —— 有档不用，等于自己关禁闭。
  // 修：到链尾且后续确实无路时，允许回绕扫全链，但候选必须过三道护栏（防历史上的「自己跟自己抢模型」）：
  //   ① 探针明确 ok（回绕是「回头再试」，不能拿真实回合去猜）；
  //   ② 30 分钟内真实失败 <2 次（这档现在真不行就别回去撞）；
  //   ③ 档位/账号并发未满（回去也是排队，还会跟别的会话互抢）。
  // 同一会话两次回绕间隔 ≥60s，防乒乓。
  const TAIL_REWIND_GAP_MS = 60_000;

  // 前进一位；已到链尾返回 null（调用方据此决定是否还值得重试）。


  ({ advanceModelChain: scope.advanceModelChain } = createChainAdvance({
    resolveModelChain: scope.resolveModelChain,
    currentContextTokens: scope.currentContextTokens,
    pickDowngradeTier,
    kindCeilingOf: scope.kindCeilingOf,
    chainPolicy: scope.chainPolicy,
    rotateForWindowShrink,
    TAIL_REWIND_GAP_MS,
    STATE_DIR: scope.STATE_DIR,
    getModelSelectionEpoch: () => scope.modelSelectionEpoch,
    setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; },
    saveModelChainState: scope.saveModelChainState,
    // 包一层 getter 闭包：isGatewayChainTier 在更靠后的阶段装配，工厂这里若直接取当前值会拿到 undefined。
    isGatewayChainTier: (t) => (typeof scope.isGatewayChainTier === 'function' ? scope.isGatewayChainTier(t) : false),
  }));
  // 函数体已搬到 src/bridge-park-on-all-failed.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.parkOnAllFailedImpl = null;
  // parkOnAllFailed 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 返回 { switched }：非 null 表示已沿链换下一家；null 表示仍停在原模型重试。
  scope.handleQuotaExhausted = createQuotaExhaustedHandler({
    isTierQuotaExhausted: scope.isTierQuotaExhausted, quarantineTier: scope.quarantineTier, quotaMonitorState: scope.quotaMonitorState, refreshAutoPromotion: scope.refreshAutoPromotion, recoverPromptOverflow: scope.recoverPromptOverflow,
  });

  // 函数体已搬到 src/bridge-model-failure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.handleModelFailureImpl = null;
  // handleModelFailure 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 成功回复后调用：尝试升档（便宜模型恢复了就往上走）。
  // 2026-11-04 深度优化：原来这里独立实现了一套「必须降级满 30 分钟 + 前段 30 分钟没失败」的判定，
  // 和探针那套口径不同，结果就是「探针说能用、光标还锁在低档」。现在统一走 pickUpgradeTarget。
  // 成功回复是最可靠的「模型健康」信号，所以这里不额外设时间门槛——安静期由 pickUpgradeTarget 管。
  // 函数体已搬到 src/bridge-maybe-restore-model-chain.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let maybeRestoreModelChainImpl = null;
  function maybeRestoreModelChain(...args) {
    if (!maybeRestoreModelChainImpl) maybeRestoreModelChainImpl = createMaybeRestoreModelChain({ modelChainCursor: modelChainCursor, sessionModelCache: sessionModelCache, modelChainDemotedAt: modelChainDemotedAt, log: log, modelChainIndexOf: scope.modelChainIndexOf, resolveModelChain: scope.resolveModelChain, recordTierOutcome: scope.recordTierOutcome, pickUpgradeTarget: scope.pickUpgradeTarget, SESSION_MODEL_CACHE_TTL_MS: scope.SESSION_MODEL_CACHE_TTL_MS , state: scope.state, smartRegulate: scope.smartRegulate, saveModelChainState: scope.saveModelChainState, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } , getState: () => scope.state });
    return maybeRestoreModelChainImpl(...args);
  }
  scope.maybeRestoreModelChain = maybeRestoreModelChain;

  // per-key 模型覆盖：config.json 的 dsh.modelOverrides = [{ prefix, provider, model, reasoningEffort? }]，
  // 按 key 前缀匹配（如 "private:"）。未命中一律回退到模型链（链头 = 最想用的那家）。
  // 函数体已搬到 src/bridge-session-model.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveSessionModelImpl = null;
  // resolveSessionModel 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 返回 'applied' | 'not-found' | 'failed'。
  // 'not-found' 表示 DSH 侧会话已经不存在（DSH 重启、异常退出、归档竞态），
  // 本地映射已失效，调用方必须退役重建，否则每条消息都会对着一个不存在的会话重试。
  // ── 逐轮视觉路由（2026-10-30；2026-10-31 降级为**兜底**）──────────────────
  // 现在图片默认先由 Agnes 识图转成文字（见 convertImagesToText，配置
  // socialV2.media.imageDescribe），走不到这里。这条路只在「识图失败、原图
  // 仍留在 parts 里」时才用上，作用是别让那一轮的图彻底白给。
  // 为什么不能「把她整个换成能看图的模型」：能看图 ≠ 该用看图模型说话。
  // 实测（scripts/probe-vision.mjs，纯色图问颜色）：
  //   zhipu/glm-4.5-flash  ❌ session/attachment-invalid: does not support image input（群聊链头）
  //   hfapi/hy3            ✅ 绿色（私聊链头，也是群聊链第 2 位）
  //   bailian/deepseek-v4.1-flash ✅ 绿色
  //   hfapi/glm-5.3-flash  ❌ 答"红"（声明了 image，实际看不见，靠猜）
  // 所以只在「这一轮真的有图」时把会话临时切到视觉模型，下一轮纯文字再切回来。
  const VISION_MODEL = (() => {
    const m = scope.cfg.socialV2?.media?.visionModel;
    if (m && m.provider && m.model) return { provider: String(m.provider), model: String(m.model) };
    return { provider: 'hfapi', model: 'hy3' };
  })();
  scope.STICKY_VISION_MAX_MS = 6 * 3600_000;

  /**
   * 保证「这一轮」用的模型能处理这一轮的内容。
   * @returns {Promise<boolean>} 这一轮是否可以带 image part
   */
  // 函数体已搬到 src/bridge-ensure-turn-model.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let ensureTurnModelImpl = null;
  async function ensureTurnModel(...args) {
    if (!ensureTurnModelImpl) ensureTurnModelImpl = createEnsureTurnModel({ sessionOnVisionModel: sessionOnVisionModel, sessionModelCache: sessionModelCache, writeAppliedBaseline: writeAppliedBaseline, sessionModelReadCache: sessionModelReadCache, log: log, unwrap: unwrap, modelAppliedSessions: modelAppliedSessions, resolveSessionModel: scope.resolveSessionModel, SEND_IMAGES: scope.SEND_IMAGES, VISION_MODEL_FALLBACK: scope.VISION_MODEL_FALLBACK, api: scope.api, VISION_MODEL, cfg: scope.cfg , REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT});
    return ensureTurnModelImpl(...args);
  }
  scope.ensureTurnModel = ensureTurnModel;

  // opts.needVision（2026-11-17）：这一轮**真的有图要它看**。为 true 时不再沿用链当前
  // 停的那一档，而是换成 pickVisionTier() 挑出的"真能读图"的档 —— 因为 officeace /
  // codearts 这类档是物理层面拒绝图片输入（session/attachment-invalid），开 twin 也救不回来。
  // 2026-12-15：动态目录 provider 的「选档前对账」。
  //
  // 背景（当晚实测，不是推断）：小浣熊服务端是多节点，各自报不同的模型集 —— 同一分钟内
  // 两次 `session.modelCatalog` 就拿到两套（3 个：qwen4-max/minimax-m4/glm-5-3；
  // 4 个：6-9-flash/6-8-flash-lite/qwen4-max/glm-5-3-flash）。于是：
  //   · 链上写死任何具体名都只有随机命中率；
  //   · 选不上时这一档白丢，会话掉到下一个 provider，还多花一次全量重算；
  //   · `probe-chain-catalog` 拿到的快照也就不等于可达性（同一天第二次踩这个坑）。
  //
  // 所以在这里兜一层：进 provider 属于「名字由上游滚动下发」的那几个时，先对一次账，
  // 链上名不在册就换成同组里**免费档优先**的第一个在册档。失败一律按原样走，
  // 绝不让「对账」本身变成新的故障点。
  scope.DYNAMIC_CATALOG_PROVIDERS = new Set(['raccoon', 'raccoon-vision']);
  scope.dynamicTierCatalog = { at: 0, groups: null };
  // 函数体已搬到 src/bridge-dynamic-catalog-groups.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.dynamicCatalogGroupsImpl = null;
  // dynamicCatalogGroups 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 2026-12-15 第二版：对账改问**小浣熊官方**，不再只听 DSH 插件目录。
  //
  // 为什么（当晚实测，硬证据）：官方 `GET /api/web/llm/v2/model_catalog` 一次稳定返回
  // 12 个模型、9 个 visible=true，且是**单一真源**（连调多次完全一致）；而 DSH 插件目录
  // 同一分钟能给 3 个 / 4 个两套（多节点各报一套）。更要命的是链上旧名早就对不上了：
  //   · 官方是 `sn-deepseek-v4-1-flash-1017` / `-1214`，插件兜底还写着 `sn-deepseek-v4-1-flash`
  //   · 官方是 `sn-kimi-k3-1-pro`，插件写 `sn-kimi-k3`
  // 这就是「模型更新了、名字对不上」的真因。听官方的，改名自动跟，不用再手改链。
  //
  // 官方也拉不到（token 过期 / 断网 / 超时）→ 回落原来的 DSH 目录逻辑；两边都拿不到
  // 就按原样走。对账失败绝不阻断本轮，这是底线。
  scope.raccoonOfficialCache = { at: 0, models: null };
  // 函数体已搬到 src/bridge-read-raccoon-credential.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.readRaccoonCredentialImpl = null;
  // readRaccoonCredential 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-raccoon-official-models.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.raccoonOfficialModelsImpl = null;
  // raccoonOfficialModels 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-reconcile-dynamic-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.reconcileDynamicTierImpl = null;
  // reconcileDynamicTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.pickVisionForTurn = createVisionPicker({
    catalogTierCanSeeImages: scope.catalogTierCanSeeImages, pickVisionTier: scope.pickVisionTier, logThrottled: logThrottled, log: log, VISION_PROVEN_TWINS: scope.VISION_PROVEN_TWINS, VISION_WRAPPER: scope.VISION_WRAPPER,
  });

  scope.applyVisionWrapper = createVisionWrapperApplier({
    visionWrapperFor: scope.visionWrapperFor, unwrap: unwrap, api: scope.api, modelAppliedSessions: modelAppliedSessions, modelSelectionEpoch: scope.modelSelectionEpoch, sessionModelCache: sessionModelCache,
    writeAppliedBaseline: writeAppliedBaseline, sessionModelReadCache: sessionModelReadCache, sessionOnVisionModel: sessionOnVisionModel, sessionStickyVision: sessionStickyVision,
    log: log, logThrottled: logThrottled, VISION_TWIN_MISSING: scope.VISION_TWIN_MISSING,
  });

  scope.applyModel = createModelApplier({
    unwrap: unwrap, api: scope.api, modelAppliedSessions: modelAppliedSessions, modelSelectionEpoch: scope.modelSelectionEpoch, sessionModelCache: sessionModelCache, writeAppliedBaseline: writeAppliedBaseline,
    sessionModelReadCache: sessionModelReadCache, sessionOnVisionModel: sessionOnVisionModel, sessionStickyVision: sessionStickyVision, resolveModelChain: scope.resolveModelChain,
    log: log, logThrottled: logThrottled, sleep: scope.sleep,
    isGatewayChainTier: (t) => (typeof scope.isGatewayChainTier === 'function' ? scope.isGatewayChainTier(t) : false),
  });

  // 函数体已搬到 src/bridge-chat-model-ensure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ensureChatModelImpl = null;
  // ensureChatModel 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 会话标题 = QQ 账号名（2026-11-05）──────────────────────────────────
  //
  // 病灶：DSH 新建会话的默认标题是「【当前时间】2026/11/4（周三）」——**同一天建的
  // 所有会话标题一字不差**。而 ensureSession 原来只在 `cfg.sessionTitles[key]` 显式
  // 配过标题时才改名，那份配置一直是空的 {}，只有群聊有「查不到就退回群名」的兜底。
  // 结果私聊全部顶着默认时间戳标题，老大在 DSH 列表里看到 4 个一模一样的会话，
  // 根本认不出哪个是大叔哪个是自己（2026-11-05 00:45 实测：5 个活跃会话 4 个同名）。
  //
  // 现在的口径：**标题必须等于 QQ 账号名**。
  //   · 群聊 → get_group_info 的 group_name（沿用原有逻辑）
  //   · 私聊 → get_stranger_info 的 remark（备注优先），没有备注用 nickname
  //   · 名字缓存 7 天（state.sessionTitleCache），避免每次建会话都多打一次网关；
  //     查不到就**不写缓存**、也不改名（宁可留默认标题，也不挂个假名字）
  //   · cfg.sessionTitles[key] 仍然最优先，手动配置永远盖过自动解析
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function syncRoomTokenFile(...args) {
    if (!scope.syncRoomTokenFileImpl) scope.syncRoomTokenFileImpl = createSyncRoomTokenFile({ fs: fs, path: path, log: log, roomTokenKeys: scope.roomTokenKeys, roomTokenBlock: scope.roomTokenBlock, socialV2: scope.socialV2, TOKEN_AGENTS_FILES: scope.TOKEN_AGENTS_FILES, ROOM_TOKEN_BEGIN: scope.ROOM_TOKEN_BEGIN, ROOM_TOKEN_END: scope.ROOM_TOKEN_END, ROOM_AGENTS_FILE: scope.ROOM_AGENTS_FILE, getPublishedRoomSignature: () => scope.publishedRoomSignature, setPublishedRoomSignature: (v) => { scope.publishedRoomSignature = v; } });
    return scope.syncRoomTokenFileImpl(...args);
  }
  scope.syncRoomTokenFile = syncRoomTokenFile;
function checkSocialV2SaveCoverage(key, st, saved) {
    for (const field of Object.keys(st || {})) {
      if (field in saved) continue;
      if (scope.SOCIAL_V2_CHECK_IGNORE.has(field)) continue;
      reportSocialV2FieldGap('save', key, field);
    }
  }
  scope.checkSocialV2SaveCoverage = checkSocialV2SaveCoverage;
async function processPromptQueue(...args) {
    if (!scope.processPromptQueueImpl) scope.processPromptQueueImpl = createProcessPromptQueue({ deliverPromptNow: scope.deliverPromptNow, promptQueues: scope.promptQueues });
    return scope.processPromptQueueImpl(...args);
  }
  scope.processPromptQueue = processPromptQueue;
function roleHintForMode(...args) {
    if (!scope.roleHintForModeImpl) scope.roleHintForModeImpl = createRoleHintForMode({ selectRoleText: selectRoleText, truncateText: truncateText, buildConstitutionBlock: buildConstitutionBlock, resolveConstitutionConfig: resolveConstitutionConfig, roleRawContent: scope.roleRawContent, cfg: scope.cfg , roleInjectMaxChars: scope.roleInjectMaxChars, ROOT: scope.ROOT});
    return scope.roleHintForModeImpl(...args);
  }
  scope.roleHintForMode = roleHintForMode;
async function resolveSessionTitle(key, { fresh = false } = {}) {
    const manual = scope.cfg.sessionTitles?.[key];
    if (manual) return String(manual).trim();
    if (!fresh) {
      const cached = scope.readSessionTitleCache(key);
      if (cached) return cached;
    }
    const name = await scope.fetchPeerDisplayName(key);
    if (name) { scope.writeSessionTitleCache(key, name); return name; }
    // 查不到就退回上一次我们成功用过的名字（比如网关临时抽风），总比默认标题强。
    return scope.readSessionTitleCache(key) || '';
  }
  scope.resolveSessionTitle = resolveSessionTitle;
async function applySessionTitle(...args) {
    if (!scope.applySessionTitleImpl) scope.applySessionTitleImpl = createApplySessionTitle({ log: log, resolveSessionTitle: scope.resolveSessionTitle, api: scope.api , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, state: scope.state});
    return scope.applySessionTitleImpl(...args);
  }
  scope.applySessionTitle = applySessionTitle;
async function listGroupMembersForAt(...args) {
    if (!scope.listGroupMembersForAtImpl) scope.listGroupMembersForAtImpl = createListGroupMembersForAt({ groupAtMembersCache: groupAtMembersCache, onebotHttpAction: scope.onebotHttpAction, GROUP_AT_MEMBERS_TTL_MS: scope.GROUP_AT_MEMBERS_TTL_MS, bot: scope.bot });
    return scope.listGroupMembersForAtImpl(...args);
  }
  scope.listGroupMembersForAt = listGroupMembersForAt;
function pruneGroupMemberNameCache(...args) {
    if (!scope.pruneGroupMemberNameCacheImpl) scope.pruneGroupMemberNameCacheImpl = createPruneGroupMemberNameCache({ groupMemberNameCache: groupMemberNameCache, GROUP_MEMBER_NAME_TTL_MS: scope.GROUP_MEMBER_NAME_TTL_MS });
    return scope.pruneGroupMemberNameCacheImpl(...args);
  }
  scope.pruneGroupMemberNameCache = pruneGroupMemberNameCache;
function saveInitialPrompts(...args) {
    if (!scope.saveInitialPromptsImpl) scope.saveInitialPromptsImpl = createSaveInitialPrompts({ log: log, initialPrompts: initialPrompts, initialPromptsWritable: scope.initialPromptsWritable , atomicWriteJson: scope.atomicWriteJson, INITIAL_PROMPTS_FILE: scope.INITIAL_PROMPTS_FILE});
    return scope.saveInitialPromptsImpl(...args);
  }
  scope.saveInitialPrompts = saveInitialPrompts;
function roomTokenKeys(...args) {
    if (!scope.roomTokenKeysImpl) scope.roomTokenKeysImpl = createRoomTokenKeys({ roomTokenKey: scope.roomTokenKey, cfg: scope.cfg, ROOM_TOKEN_MAX_KEYS: scope.ROOM_TOKEN_MAX_KEYS });
    return scope.roomTokenKeysImpl(...args);
  }
  scope.roomTokenKeys = roomTokenKeys;
function roomTokenBlock(...args) {
    if (!scope.roomTokenBlockImpl) scope.roomTokenBlockImpl = createRoomTokenBlock({ ROOM_TOKEN_BEGIN: scope.ROOM_TOKEN_BEGIN, ROOM_TOKEN_END: scope.ROOM_TOKEN_END });
    return scope.roomTokenBlockImpl(...args);
  }
  scope.roomTokenBlock = roomTokenBlock;
function roleRawContent(...args) {
    if (!scope.roleRawContentImpl) scope.roleRawContentImpl = createRoleRawContent({ sanitizeRoleName: sanitizeRoleName, path: path, fs: fs, readRoleState: scope.readRoleState, ROLES_DIR: scope.ROLES_DIR, ROLE_STATE_FILE: scope.ROLE_STATE_FILE, getRoleHintCache: () => scope.roleHintCache, setRoleHintCache: (v) => { scope.roleHintCache = v; } });
    return scope.roleRawContentImpl(...args);
  }
  scope.roleRawContent = roleRawContent;
function readSessionTitleCache(key) {
    const entry = scope.state.sessionTitleCache && typeof scope.state.sessionTitleCache === 'object' ? scope.state.sessionTitleCache[key] : null;
    if (!entry || typeof entry !== 'object') return '';
    if (Date.now() - Number(entry.at || 0) > scope.SESSION_TITLE_CACHE_TTL_MS) return '';
    return String(entry.name || '');
  }
  scope.readSessionTitleCache = readSessionTitleCache;
function writeSessionTitleCache(...args) {
    if (!scope.writeSessionTitleCacheImpl) scope.writeSessionTitleCacheImpl = createWriteSessionTitleCache({ state: scope.state, saveState: scope.saveState });
    return scope.writeSessionTitleCacheImpl(...args);
  }
  scope.writeSessionTitleCache = writeSessionTitleCache;
async function fetchPeerDisplayName(...args) {
    if (!scope.fetchPeerDisplayNameImpl) scope.fetchPeerDisplayNameImpl = createFetchPeerDisplayName({ logThrottled: logThrottled, queryGroupMuteV2: scope.queryGroupMuteV2, onebotHttpAction: scope.onebotHttpAction });
    return scope.fetchPeerDisplayNameImpl(...args);
  }
  scope.fetchPeerDisplayName = fetchPeerDisplayName;

  return false;
}
