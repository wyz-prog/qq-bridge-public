import * as stageNS03b from './bridge-stage-03b.js';
import { createProbeQoderOnce } from './bridge-qoder-probe.js';
import { readQoderJson, lingxiDeviceId, tierRecentFails, escalateWatchlist, collectWatchlist } from './bridge-islands-peel-2.js';
import { qoderLocalCheckin } from './bridge-islands-peel-1.js';
import { createLingxiBasicHeaders } from './bridge-lingxi-basic-headers.js';
import { createProbeLingxiOnce } from './bridge-probe-lingxi-once.js';
import { lingxiCookieCandidates, readCredential } from './bridge-io-utils.js';
import { createProbeLingxiWithCookie } from './bridge-lingxi-probe.js';
import { lingxiRegion, lastBadAtOf } from './bridge-pure-utils-more.js';
import { createSaveQuotaMonitorState } from './bridge-save-quota-monitor-state.js';
import { default as fs } from 'node:fs';
import { default as path } from 'node:path';
import { createReleaseTierQuarantine } from './bridge-release-tier-quarantine.js';
import { providerOf, quotaProbeDayKey, quotaProbeDelayMs } from './bridge-pure-utils-misc.js';
import { modelTierQuarantine, modelProviderQuarantine, modelTierCooldown, tierQuotaStrikes, modelTierFailAt, tierHealth, modelChainCursor, modelChainDemotedAt, promptOverflowAscendAt } from './bridge-state.js';
import { logThrottled, log } from './bridge-log.js';
import { createProbeUsageOnce } from './bridge-probe-usage-once.js';
import { createQuotaTier } from './bridge-quota-tier.js';
import { QUOTA_PING_ENDPOINTS } from './bridge-main-tables.js';
import { createReleaseDailyPause } from './bridge-release-daily-pause.js';
import { createQuotaProbe } from './bridge-quota-probe.js';
import { createPickUpgradeTarget } from './bridge-upgrade-target.js';
import { upgradeGuardDecision } from './bridge-pure-utils.js';
import { createRecordProbeHealth } from './bridge-record-probe-health.js';
import { createSmartRegulate } from './bridge-smart-regulate.js';
import { createEvaluateUpgradeAll } from './bridge-evaluate-upgrade-all.js';
import { createBumpProbeUsage } from './bridge-bump-probe-usage.js';
import { createQuotaMonitor } from './bridge-quota-monitor.js';
import { createScheduleQuotaProbe } from './bridge-schedule-quota-probe.js';
import { createStartQuotaMonitor } from './bridge-quota-start.js';
import { spawn } from 'node:child_process';
import { createModelChainState } from './bridge-model-chain-state.js';
import { createExpiredLimitedFreeTiers } from './bridge-expired-limited-free-tiers.js';
import { createChainResolve } from './bridge-chain-resolve.js';
import { createChainRateLimiter as createRateLimiter } from './chain-rate-limit.mjs';
// 阶段函数：runStage03（原 D:/qq-bridge-split/src/bridge.js L9310~L10809，共 1500 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage03(scope) {
function scheduleWorkbuddyAutoCheckin() { return scope.checkinDomains.workbuddy.schedule(); }
  scope.scheduleWorkbuddyAutoCheckin = scheduleWorkbuddyAutoCheckin;

  function scheduleModelscopeDailyCheckin() { return scope.checkinDomains.modelscope.schedule(); }
  scope.scheduleModelscopeDailyCheckin = scheduleModelscopeDailyCheckin;

  function scheduleDumateAutoCheckin() { return scope.checkinDomains.dumate.schedule(); }
  scope.scheduleDumateAutoCheckin = scheduleDumateAutoCheckin;

  function scheduleDoubaoAutoCheckin() { return scope.checkinDomains.doubao.schedule(); }
  scope.scheduleDoubaoAutoCheckin = scheduleDoubaoAutoCheckin;



  // 函数体已搬到 src/bridge-qoder-probe.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let probeQoderOnceImpl = null;
  async function probeQoderOnce(...args) {
    if (!probeQoderOnceImpl) probeQoderOnceImpl = createProbeQoderOnce({ readQoderJson: readQoderJson, qoderLocalCheckin: qoderLocalCheckin });
    return probeQoderOnceImpl(...args);
  }
  // ══ WPS 灵犀直连探针（2026-11-15）════════════════════════════════════════
  // 灵犀不在 DSH 的 /v1 目录里，也没有厂商 OpenAI 端点可打；对话是私有三段协议：
  //   ① POST /api/aioffice/v1/cowork/sessions              建会话
  //   ② POST /api/public/v1/credits/runs                   领 run
  //   ③ POST /api/public/v1/agent-runtime/chat/completions 对话（这里 stream:false 只探 1 token）
  // 为什么不走 pluginSessionChat：那条路会把整套 system prompt 一起发上去，
  // 每轮探针按万级 token 烧智点，20 分钟一轮根本扛不住。
  // cookie 只从插件仓库读，绝不落日志、绝不进错误信息。
  const LINGXI_BASE = 'https://lingxi.wps.cn';


  // 函数体已搬到 src/bridge-lingxi-basic-headers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let lingxiBasicHeadersImpl = null;
  function lingxiBasicHeaders(...args) {
    if (!lingxiBasicHeadersImpl) lingxiBasicHeadersImpl = createLingxiBasicHeaders({ lingxiDeviceId: lingxiDeviceId });
    return lingxiBasicHeadersImpl(...args);
  }
  // 函数体已搬到 src/bridge-probe-lingxi-once.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let probeLingxiOnceImpl = null;
  async function probeLingxiOnce(...args) {
    if (!probeLingxiOnceImpl) probeLingxiOnceImpl = createProbeLingxiOnce({ lingxiCookieCandidates: lingxiCookieCandidates, probeLingxiWithCookie });
    return probeLingxiOnceImpl(...args);
  }
  // 函数体已搬到 src/bridge-lingxi-probe.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let probeLingxiWithCookieImpl = null;
  async function probeLingxiWithCookie(...args) {
    if (!probeLingxiWithCookieImpl) probeLingxiWithCookieImpl = createProbeLingxiWithCookie({ lingxiBasicHeaders, isTierQuotaExhausted: scope.isTierQuotaExhausted, isTierThrottled: scope.isTierThrottled, LINGXI_BASE, lingxiDeviceId: lingxiDeviceId, lingxiRegion: lingxiRegion });
    return probeLingxiWithCookieImpl(...args);
  }

  scope.quotaMonitorState = { lastRunAt: 0, results: {}, tiers: {}, probeUsage: { day: '', total: 0, byTarget: {} } };
  let quotaMonitorTimer = null;
  let quotaRecoveryTimer = null;

  // 函数体已搬到 src/bridge-load-quota-monitor-state.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.loadQuotaMonitorStateImpl = null;
  // loadQuotaMonitorState 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-save-quota-monitor-state.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let saveQuotaMonitorStateImpl = null;
  function saveQuotaMonitorState(...args) {
    if (!saveQuotaMonitorStateImpl) saveQuotaMonitorStateImpl = createSaveQuotaMonitorState({ fs: fs, path: path, QUOTA_MONITOR_PATH: scope.QUOTA_MONITOR_PATH, quotaMonitorState: scope.quotaMonitorState , STATE_DIR: scope.STATE_DIR});
    return saveQuotaMonitorStateImpl(...args);
  }
  // 链上去重后的档位清单（探针目标）：顺序跟链走，配置改了自动跟着变。
  // 函数体已搬到 src/bridge-quota-probe-targets.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.quotaProbeTargetsImpl = null;
  // quotaProbeTargets 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // tiersOfProvider 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 探针结果的新鲜度检查：过期结果不足以支撑升档决策（旧版完全没看时间戳，
  // 一个 provider 被移出链后它的旧结论会一直影响判断）。
  // tierProbe 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 探针通 = 这一档又活了（充值/换钥/额度重置）→ 解除隔离。
  // 光标不在这里硬拉：交给统一的升档评估（evaluateUpgradeAll）按「窗口/失败安静期/其它档状态」判断，
  // 避免「longcat 一恢复就把一个 40 万上下文的会话硬塞回 1M 档再 1261」。
  // ── PROBE_GATE（2026-11-11 00:20）──────────────────────────────────────────
  // 1-token ping 探针只证明「这一个 token 发得出去」，**不证明账号额度已恢复**。
  // 现场（11-10 23:46、11-11 00:15 两次一模一样）：modelscope 免费额度耗尽
  // 429 insufficient_quota → 账号级长隔离 → 18 分钟后 ping 探针偶发 200 → 这里
  // 无条件解禁 → 链又把群聊选上去 → 12K 上下文真实回合立刻撞 429 → 再隔离。
  // 一晚上循环往复，群聊就一直「运行失败」。
  //
  // 规则：仍处于「账号级长隔离」（隔离剩余 > 2 小时）的档，ping 探针不得提前放行；
  //       只有 usage 型探针（读得到真实额度数字）或人工 clear / 隔离到期才解禁。
  // 短冷却（≤30 分钟，含受保护 provider 的冷却）不受此闸门约束 —— 这正是
  // 「hf 恢复后探针一通就自动接回」要走的路，闸门绝不能把它堵死。
  const PROBE_GATE_MIN_LEFT_MS = 2 * 3600_000;
  // 【2026-11-30 loomy ping 放行例外】老大拍板：loomy 三个号常在积分没用完时被判
  // 账号级额度耗尽长隔离(>2h)，ping 探针偶发通过却被闸门挡住，只能等日切/人工 clear，
  // 老毛病反复出现（历史日志 18 次）。而 loomy 的 credits 接口恒返回 -1，读不到真实
  // 余额，没法像灵犀那样用 usage 语义绕过闸门。故给明确列出的档开例外：ping 通过即放行。
  // 代价（已向老大明示并获认可）：若真是额度耗尽，ping 通过只证明 1 token 发得出去，
  // 放行后一个真实回合可能再撞额度→再隔离；宁可多撞一次，也不要有积分却被锁一天。
  // 只列明确需要的档，router 是虚拟 provider（含 qoder-light 等），绝不整厂放行。
  const PING_RELEASE_TIERS = () => scope.chainPolicy().pingReleaseTiers instanceof Set
    ? scope.chainPolicy().pingReleaseTiers
    : new Set();
  // 函数体已搬到 src/bridge-release-tier-quarantine.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let releaseTierQuarantineImpl = null;
  function releaseTierQuarantine(...args) {
    if (!releaseTierQuarantineImpl) releaseTierQuarantineImpl = createReleaseTierQuarantine({ providerOf: providerOf, modelTierQuarantine: modelTierQuarantine, modelProviderQuarantine: modelProviderQuarantine, logThrottled: logThrottled, modelTierCooldown: modelTierCooldown, tierQuotaStrikes: tierQuotaStrikes, modelTierFailAt: modelTierFailAt, log: log, tiersOfProvider: scope.tiersOfProvider, PING_RELEASE_TIERS, PROBE_GATE_MIN_LEFT_MS, quotaMonitorState: scope.quotaMonitorState , saveModelChainState: scope.saveModelChainState, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return releaseTierQuarantineImpl(...args);
  }
  // 2026-12-16：挂到 scope —— 它是白盒（test-promotion-exclusion 等）要直接调的隔离解禁入口，
  // 拆分后只留在函数作用域，h.releaseTierQuarantine 就是 undefined。
  scope.releaseTierQuarantine = releaseTierQuarantine;
  // 精确按日额度时用它：额度是「次日重置」而不是「渐进阶梯」，直接指定解禁时间。
  // 函数体已搬到 src/bridge-quarantine-tier-until.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.quarantineTierUntilImpl = null;
  // quarantineTierUntil 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-probe-usage-once.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let probeUsageOnceImpl = null;
  async function probeUsageOnce(...args) {
    if (!probeUsageOnceImpl) probeUsageOnceImpl = createProbeUsageOnce({ readCredential: readCredential, isTierQuotaExhausted: scope.isTierQuotaExhausted });
    return probeUsageOnceImpl(...args);
  }
  // 逐档 1-token 探针：问的是「这一档还能不能用」，不是「这个 provider 还能不能用」。

  const __stageDestruct1 = createQuotaTier({
    probeQoderOnce,
    officeAceLiveCredits: scope.officeAceLiveCredits,
    probeLingxiOnce,
    isTierThrottled: scope.isTierThrottled,
    routerV1Endpoint: scope.routerV1Endpoint,
    routerV1Headers: scope.routerV1Headers,
    isTierQuotaExhausted: scope.isTierQuotaExhausted,
    isTierHardFail: scope.isTierHardFail,
    QUOTA_PING_ENDPOINTS: QUOTA_PING_ENDPOINTS,
    coolDownTier: scope.coolDownTier,
    isGatewayChainTier: scope.isGatewayChainTier,
    tiersOfProvider: scope.tiersOfProvider,
    countOtherUsableTiers: scope.countOtherUsableTiers,
    chainPolicy: scope.chainPolicy,
    adaptiveRegulateCfg: scope.adaptiveRegulateCfg,
    resolveQuarantineScope: scope.resolveQuarantineScope,
    // 延迟委托：这里只是把函数"交给"下游工厂，真正调用发生在启动很久之后；
    // 但 saveModelChainState 现在是 createModelChainState 解构出来的 const，
    // 直接传引用会在这一行就取值 → TDZ（Cannot access before initialization）。
    saveModelChainState: (...args) => scope.saveModelChainState(...args),
    isProtectedProvider: scope.isProtectedProvider,
    MODEL_SCOPED_QUOTA_RE: scope.MODEL_SCOPED_QUOTA_RE,
  }); const { probeTierOnce } = __stageDestruct1; ({ quarantineTier: scope.quarantineTier } = __stageDestruct1);
  // 函数体已搬到 src/bridge-release-daily-pause.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let releaseDailyPauseImpl = null;
  function releaseDailyPause(...args) {
    if (!releaseDailyPauseImpl) releaseDailyPauseImpl = createReleaseDailyPause({ log: log, saveModelPause: scope.saveModelPause, getModelPausedUntil: () => scope.modelPausedUntil, setModelPausedUntil: (v) => { scope.modelPausedUntil = v; }, getModelPauseReason: () => scope.modelPauseReason, setModelPauseReason: (v) => { scope.modelPauseReason = v; }});
    return releaseDailyPauseImpl(...args);
  }
  // 把一次探针结论落到具体档位（旧版落到 provider 上，导致一档好/坏会误判整厂）。
  const { applyProbeResult } = createQuotaProbe({
    quarantineTier: scope.quarantineTier,
    quarantineTierUntil: scope.quarantineTierUntil,
    releaseTierQuarantine,
    releaseDailyPause,
    QUOTA_USAGE_BLOCK_RATIO: scope.QUOTA_USAGE_BLOCK_RATIO,
    QUOTA_POOL_BACKED_PROVIDERS: scope.QUOTA_POOL_BACKED_PROVIDERS,
    QUOTA_REQ_HARDCAP_RATIO: scope.QUOTA_REQ_HARDCAP_RATIO,
    isProtectedProvider: scope.isProtectedProvider,
    QUOTA_USAGE_WARN_RATIO: scope.QUOTA_USAGE_WARN_RATIO,
  });
  let quotaMonitorRunning = false;




  // ── 升档评估（唯一判定入口）──────────────────────────────────────────────
  // 2026-11-04 深度优化：合并原来两套互相打架的升档实现。
  // 旧版有两条路径：evaluateUpgradeAll（每轮探针后跑，5 分钟窗口）和 maybeRestoreModelChain
  // （每次成功回复跑，要等降级满 30 分钟）。两条各自挑「链前段第一个看起来能用的档」，
  // 于是出现「探针 00:36 就说 bailian 可用，光标却还锁在 hfapi」——因为另一条路的 30 分钟没过。
  // 现在只剩这一个判定函数，两个调用点共用，杜绝两套逻辑再次分叉。
  // 函数体已搬到 src/bridge-upgrade-target.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pickUpgradeTargetImpl = null;
  function pickUpgradeTarget(...args) {
    if (!pickUpgradeTargetImpl) pickUpgradeTargetImpl = createPickUpgradeTarget({ tierHealth: tierHealth, upgradeGuardDecision: upgradeGuardDecision, lastBadAtOf: lastBadAtOf, logThrottled: logThrottled, modelTierFailAt: modelTierFailAt, tierRecentFails: tierRecentFails, resolveModelChain: scope.resolveModelChain, chainPolicy: scope.chainPolicy, currentContextTokens: scope.currentContextTokens, kindCeilingOf: scope.kindCeilingOf, isTierBlocked: scope.isTierBlocked, modelWindowOf: scope.modelWindowOf, tierProbe: scope.tierProbe, quotaAtLimit: scope.quotaAtLimit, recentBadCount: scope.recentBadCount, adaptiveRegulateCfg: scope.adaptiveRegulateCfg, tierLoadSnapshot: scope.tierLoadSnapshot, tierConcurrencyLimit: scope.tierConcurrencyLimit, providerLoadSnapshot: scope.providerLoadSnapshot, providerConcurrencyLimit: scope.providerConcurrencyLimit, HEALTH_UPGRADE_BLOCK_MS: scope.HEALTH_UPGRADE_BLOCK_MS });
    return pickUpgradeTargetImpl(...args);
  }
  // ══════════ 自适应调控（2026-11-08：让调配跟着实时情况变，而不是等下一轮探针）══════════
  //
  // 实测现场：01:14:29 群聊在 hfapi/hy3 撞 503「服务器资源已被占满」，日志写的是
  // 「容量不足（第 1 次），仍在 hfapi/hy3 退避重试（未降级）」。同一档 01:03 已经挂过一次，
  // 01:06 主动升档又把 3 个会话一起塞进这个 2 并发的档。而智能调控只在
  // evaluateUpgradeAll（探针跑完，常规 20 分钟 / 降级态 5 分钟，热聊时还会让路）和
  // maybeRestoreModelChain（**成功回复**时）被调用 —— 失败路径一次都不评估。
  // 于是「刚报错 → 健康分掉了 → 没人看 → 继续在同一个档上撞 3 次 → 才降级」。
  // 这三条纯函数就是补这个闭环：感知（真实失败）→ 决策（当场）→ 执行（立刻换档）。
  scope.ADAPTIVE_REGULATE_DEFAULTS = Object.freeze({
    enabled: true, badWindowMs: 300_000, badThreshold: 2, ownFailThreshold: 2,
    reactiveMinDwellMs: 45_000, upgradeQuietAfterFailMs: 600_000,
    upgradeCheckConcurrency: true, upgradeMaxPerRound: 1, dailyWallAutoRelease: true,
  });
  // 函数体已搬到 src/bridge-adaptive-regulate-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.adaptiveRegulateCfgImpl = null;
  // adaptiveRegulateCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-note-reactive-failure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.noteReactiveFailureImpl = null;
  // noteReactiveFailure 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-other-failure-keys-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.otherFailureKeysOfImpl = null;
  // otherFailureKeysOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-smart-regulate-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.smartRegulateCfgImpl = null;
  // smartRegulateCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 升档护栏的时间跨度：30 分钟内有 ≥2 次真实失败就不往这档升。
  // 比 smartRegulate 的 1 小时窗口短，是因为升档要「尽快能升回去」，不能一挂就锁一小时。
  scope.HEALTH_UPGRADE_BLOCK_MS = 30 * 60_000;
  /** 纯函数：snap 里最近 spanMs 内的失败事件数（不含 ok）。 */
  // 函数体已搬到 src/bridge-recent-bad-count.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recentBadCountImpl = null;
  // recentBadCount 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /**
   * reserved2 模式下「回合成功」的唯一可靠信号：工具把回复真正发出来了。
   * 旧版这里完全不打点（只有失败会入账），于是健康分只往下走、永远升不回来，
   * 也解释了一直 tiers=0 —— 那说明「一次成功都没记过」（2026-11-07 查）。
   */
  // 函数体已搬到 src/bridge-record-serve-success-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordServeSuccessForImpl = null;
  // recordServeSuccessFor 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-record-tier-outcome.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordTierOutcomeImpl = null;
  // recordTierOutcome 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /**
   * 探针结果入健康账（2026-11-15，弱信号）。
   *
   * 为什么必须补这一步：`smartRegulate` 的 `seenOf` 靠「这档有没有健康记录」判断档位
   * 是否被真实用过；而此前只有真实回合入账 → 链上 12 档里只有 3 档有记录，智能层
   * 对多数档没有依据，实际跳档全退回线性上下级（日志里 [smart] 为 0 条）。
   * 探针只值 1 个 token，"可用"不等于真实质量，所以按 0.35 权重记，不参与连击。
   */
  // 函数体已搬到 src/bridge-record-probe-health.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordProbeHealthImpl = null;
  function recordProbeHealth(...args) {
    if (!recordProbeHealthImpl) recordProbeHealthImpl = createRecordProbeHealth({ recordTierOutcome: scope.recordTierOutcome });
    return recordProbeHealthImpl(...args);
  }
  /** 纯函数：0~100 健康分。只看传入快照与当前时刻，不读模块级状态。 */

  // ── 失败归因校验（2026-11-07）────────────────────────────────────────────
  // 错误码是带「厂商标签」的：1302~1305 / 1113 只可能来自智谱，
  // `8 requests per minute` 只可能来自 hfapi。可 handleModelFailure 拿到的是
  // 「会话缓存里的当前模型」，它比真实出错的那一轮滞后一步——
  // 01:18:03 实测：智谱的 1302 被记到了 modelscope/Qwen/Qwen3.5 头上，于是
  // 一份还有额度的免费档被冷却掉，真出问题的那档毫发无伤。
  // 这正是「一边报错说没模型可用、一边免费额度没吃完」的直接来源。
  scope.TIER_FINGERPRINTS = [
    ['zhipu', /\b130[2-5]\b|\b1113\b|智谱|bigmodel\.cn/i],
    ['hfapi', /8\s*requests?\s*per\s*minute|hf\.space|huggingface/i],
    ['modelscope', /modelscope|魔搭/i],
    ['bailian', /bailian|dashscope|百炼/i],
    ['longcat', /longcat|meituan|美团/i],
    ['tokenhub', /tokenhub/i],
    // 2026-11-15 补：链上真实存在的另外四家，认不出来它们就会把错记到无辜档上。
    ['codearts', /codearts|码道|ModelArts\.|InferHub/i],
    ['officeace', /officeace/i],
    ['our-free-model', /our-free-model|kilo-auto/i],
    // router 组合（loomy-glm / loomy-spark）：只有它自己的通道话术才算它的错，
    // 客户端登录态问题另走 transport 桶（见 TIER_TRANSPORT_RE）。
    ['router', /loomy|\bspark-x2\.6\b|GLM-5\.3-Flash|\brouter\b.*combo/i],
    // qoder 是「装了但没配 PAT」的外来 provider（2026-11-14 17:54:44 现场）。
    // 它不在任何链上，但它的 401 当时被记到了 router 头上并把 router 封了一天。
    ['qoder', /qoder/i],
    // 2026-11-15：灵犀（WPS 灵犀）接内部任务链后，它的失败也必须认回自己，
    // 否则会被记到链上无辜的 codearts/果办头上。
    ['wps-lingxi', /wps-lingxi|lingxi|灵犀/i],
    // 2026-12-05：天翼轻量（teleagent）报 401 时错误文本自带 "teleagent:" 前缀，
    // 但旧指纹表没有它 → 归因退回「会话当前档」，把无辜的 dumate 隔离一整天。
    // 实测 12:33:18「teleagent: HTTP 401 code=40109 current user is banned」被记到 dumate。
    ['teleagent', /teleagent|天翼/i],
    // 2026-12-28：小浣熊（raccoon）撞 200108/200109 时错误文本自带 "raccoon:" 前缀，
    // 旧指纹表没有它 → 归因退回会话当前档（实测记到 modelscope/Qwen），真正出错的
    // raccoon 号没进隔离表、下一轮又被选中继续撞，每撞一次被上游记一次异常。
    ['raccoon', /raccoon|sensenova|小浣熊/i],
  ];
  // OpenAI 系的通用错误类型名：它们只说明「错在哪一类」，不说明「谁错的」，
  // 拿去当厂商标识会让真正的 key 失效失去惩罚（反而更糟）。命中就别用。
  scope.GENERIC_ERROR_TYPES = new Set([
    'error', 'api', 'api_error', 'invalid_request', 'invalid_request_error', 'authentication',
    'authentication_error', 'permission', 'permission_error', 'rate_limit', 'rate_limit_error',
    'insufficient_quota', 'server', 'server_error', 'not_found', 'timeout', 'overloaded',
    'bad_request', 'unauthorized', 'forbidden',
  ]);
  /**
   * 从 `"type":"qoder_error"` 这种错误体里抽厂商标识。
   * 为什么需要它：新接一家 provider 时没人会记得同步 TIER_FINGERPRINTS，
   * 而认不出厂商的失败会退回「罚会话当前档」——那就是 17:54:44 那次自锁。
   * 抽出来也不一定是链上有的厂商，attributeFailureTier 会按「链上没这家 → 不罚任何档」处理。
   */
  // 函数体已搬到 src/bridge-provider-from-error-type.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.providerFromErrorTypeImpl = null;
  // providerFromErrorType 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 纯函数：从错误文本认出「这是哪家的错误」。认不出返回 ''。 */
  // fingerprintProviderOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /**
   * 纯函数：把失败记到「真正回错误的那一档」。
   * - 认不出厂商 → 沿用候选档（没证据时不瞎换，保持旧行为）；
   * - 认得出且候选档同厂 → 沿用候选（正常情况）；
   * - 认得出但候选档不同厂 → 改记到链上同厂第一档；
   *   链上根本没有该厂 → 返回空 tier，表示「这次不惩罚任何档」
   *   （宁可少隔离一次，也不要冤枉一份还有额度的免费档）。
   */
  // 函数体已搬到 src/bridge-attribute-failure-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.attributeFailureTierImpl = null;
  // attributeFailureTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // ── 免费额度利用率（读已有的 quotaMonitorState，不额外发请求）─────────────────
  // 用途：让「额度还闲着的免费档」优先于「已经超额的那一档」。
  // 今天的实测很典型：百炼用了 391 万 token（免费额度 100 万，3.9 倍），
  // 而 modelscope 只用了 1%、智谱不到 1% —— 链上却几乎不往那两家派活。
  // 只读、只影响打分，不参与隔离判定（额度是账号级的，混进隔离会误伤）。
  // 函数体已搬到 src/bridge-quota-ratio-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.quotaRatioOfImpl = null;
  // quotaRatioOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 2026-11-16：额度闸门共用判定 ——「这一家的额度是不是已经用到该让位了」。
  // 只认能读到数字的额度（usage 比例 / 积分余额折算）；读不到（null）一律当「没到线」，
  // 否则探针 skip 的档会被永远判死在门外。智能调控关闭时也不拦（尊重 mode=off）。
  // 函数体已搬到 src/bridge-quota-at-limit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.quotaAtLimitImpl = null;
  // quotaAtLimit 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-health-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.healthSnapshotImpl = null;
  // healthSnapshot 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 薄壳：收集实时状态 → 调纯函数 → apply 时改光标；shadow 只记日志并返回 null。 */


  const { smartRegulate } = createSmartRegulate({
    smartRegulateCfg: scope.smartRegulateCfg,
    adaptiveRegulateCfg: scope.adaptiveRegulateCfg,
    resolveModelChain: scope.resolveModelChain,
    modelChainIndexOf: scope.modelChainIndexOf,
    chainPolicy: scope.chainPolicy,
    currentContextTokens: scope.currentContextTokens,
    effectivePromotion: scope.effectivePromotion,
    quotaRatioOf: scope.quotaRatioOf,
    recentBadCount: scope.recentBadCount,
    isTierBlocked: scope.isTierBlocked,
    modelWindowOf: scope.modelWindowOf,
    tierQuality: scope.tierQuality,
    ROUTE_DECISIONS_FILE: scope.ROUTE_DECISIONS_FILE,
    getModelSelectionEpoch: () => scope.modelSelectionEpoch,
    setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; },
    // 延迟委托：saveModelChainState 是 createModelChainState 解构出的 const，
    // 而本装配点在它之前，直接传引用会 TDZ
    saveModelChainState: (...args) => scope.saveModelChainState(...args),
  });
  // 函数体已搬到 src/bridge-evaluate-upgrade-all.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let evaluateUpgradeAllImpl = null;
  function evaluateUpgradeAll(...args) {
    if (!evaluateUpgradeAllImpl) evaluateUpgradeAllImpl = createEvaluateUpgradeAll({ modelChainCursor: modelChainCursor, modelChainDemotedAt: modelChainDemotedAt, log: log, adaptiveRegulateCfg: scope.adaptiveRegulateCfg, resolveModelChain: scope.resolveModelChain, modelChainIndexOf: scope.modelChainIndexOf, pickUpgradeTarget , smartRegulate, saveModelChainState: scope.saveModelChainState, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return evaluateUpgradeAllImpl(...args);
  }

  // 有回合正在跑时先不探测（2026-11-04 新增）。
  // 为什么：智谱免费档只有 **1 个并发**，探针和真实回合撞在一起时，被 1305 挡掉的
  // 往往是回合本身——用户在 QQ 里看到的是「她没回话」，而不是探针失败。
  // 探针本来就不是实时的东西，晚一分钟毫无损失。
  let quotaProbeDeferrals = 0;
  let quotaProbeRetryTimer = null;
  // 每日探针用量（2026-11-29）：按本地日期计数，跨天自动清零；只统计真正发出的请求。
  let quotaProbeBudgetWarnedDay = '';
  function quotaProbeUsedToday() {
    const pu = scope.quotaMonitorState.probeUsage;
    return pu.day === quotaProbeDayKey() ? Number(pu.total) || 0 : 0;
  }
  // 函数体已搬到 src/bridge-bump-probe-usage.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let bumpProbeUsageImpl = null;
  function bumpProbeUsage(...args) {
    if (!bumpProbeUsageImpl) bumpProbeUsageImpl = createBumpProbeUsage({ quotaProbeDayKey: quotaProbeDayKey, quotaMonitorState: scope.quotaMonitorState });
    return bumpProbeUsageImpl(...args);
  }
  function anyTurnInFlight() {
    const now = Date.now();
    for (const [, at] of scope.turnLastEventAt) {
      if (now - Number(at) < 45_000) return true;
    }
    return scope.pendingWakeKeys.size > 0;
  }

  const { runQuotaMonitor } = createQuotaMonitor({
    chainPolicy: scope.chainPolicy,
    quotaProbeUsedToday,
    saveQuotaMonitorState,
    anyTurnInFlight,
    probeUsageOnce,
    bumpProbeUsage,
    tiersOfProvider: scope.tiersOfProvider,
    recordProbeHealth,
    quotaProbeTargets: scope.quotaProbeTargets,
    refreshAutoPromotion: scope.refreshAutoPromotion,
    evaluateUpgradeAll,
    quotaMonitorState: scope.quotaMonitorState,
    QUOTA_USAGE_PROBES: scope.QUOTA_USAGE_PROBES,
    QUOTA_USAGE_BLOCK_RATIO: scope.QUOTA_USAGE_BLOCK_RATIO,
    QUOTA_POOL_BACKED_PROVIDERS: scope.QUOTA_POOL_BACKED_PROVIDERS,
    sleep: scope.sleep,
    applyProbeResult,
    probeTierOnce,
    getQuotaMonitorRunning: () => quotaMonitorRunning,
    getQuotaProbeBudgetWarnedDay: () => quotaProbeBudgetWarnedDay,
    getQuotaProbeDeferrals: () => quotaProbeDeferrals,
    getQuotaProbeRetryTimer: () => quotaProbeRetryTimer,
    setQuotaMonitorRunning: (v) => { quotaMonitorRunning = v; },
    setQuotaProbeBudgetWarnedDay: (v) => { quotaProbeBudgetWarnedDay = v; },
    setQuotaProbeDeferrals: (v) => { quotaProbeDeferrals = v; },
    setQuotaProbeRetryTimer: (v) => { quotaProbeRetryTimer = v; },
  });
  // 函数体已搬到 src/bridge-schedule-quota-probe.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleQuotaProbeImpl = null;
  function scheduleQuotaProbe(...args) {
    if (!scheduleQuotaProbeImpl) scheduleQuotaProbeImpl = createScheduleQuotaProbe({ quotaProbeDelayMs: quotaProbeDelayMs, log: log, chainPolicy: scope.chainPolicy, quotaMonitorState: scope.quotaMonitorState, runQuotaMonitor, getQuotaMonitorTimer: () => quotaMonitorTimer, setQuotaMonitorTimer: (v) => { quotaMonitorTimer = v; }});
    return scheduleQuotaProbeImpl(...args);
  }
  // 函数体已搬到 src/bridge-quota-monitor.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startQuotaMonitorImpl = null;
  function startQuotaMonitor(...args) {
    if (!startQuotaMonitorImpl) startQuotaMonitorImpl = createStartQuotaMonitor({ log: log, modelChainCursor: modelChainCursor, logThrottled: logThrottled, path: path, fs: fs, spawn: spawn, __dirname: scope.__dirname, loadQuotaMonitorState: scope.loadQuotaMonitorState, chainPolicy: scope.chainPolicy, scheduleQuotaProbe, quotaMonitorTimer, quotaMonitorState: scope.quotaMonitorState, runQuotaMonitor , getQuotaRecoveryTimer: () => quotaRecoveryTimer, setQuotaRecoveryTimer: (v) => { quotaRecoveryTimer = v; } , getQuotaMonitorTimer: () => quotaMonitorTimer });
    return startQuotaMonitorImpl(...args);
  }
  scope.startQuotaMonitor = startQuotaMonitor;

  // 监察组到期 → 自动转入「待跟进」（2026-11-17）：时间到了就把需要等的任务放进待推进。
  // 幂等由 watchlist.escalateDueItems 保证（每条只转一次；结论/删除时自动撤销）。

  setTimeout(() => { void escalateWatchlist(); }, 60_000).unref?.();
  const watchEscalateTimer = setInterval(() => { void escalateWatchlist(); }, 10 * 60_000);
  watchEscalateTimer.unref?.();

  // 监察组采集（2026-12-08）：配了 collect 的观察项每 10 分钟采一次，快照落 state/watch-metrics.jsonl。
  // 只读本地文件、不发请求；单条失败只跳过该条，不影响桥接。

  setTimeout(() => { void collectWatchlist(); }, 90_000).unref?.();
  const watchCollectTimer = setInterval(() => { void collectWatchlist(); }, 10 * 60_000);
  watchCollectTimer.unref?.();

  // 余震窗口：升档后这么久内的重复 1261 归因为「旧模型还没换掉」。
  // 取值要大于 scheduleCapacityRetry 的首轮退避（15s）+ selectModel 往返，
  // 又要小于「真的换完还装不下」的观察时间。90s 覆盖首轮 15s 与次轮 30s 退避。
  const PROMPT_OVERFLOW_AFTERSHOCK_MS = 90_000;

  /** 升档余震判定：升档后短时间内再次 1261 → 不是失败证据。
   *  返回 null 表示「不算余震」（没升过档 / 已经超过窗口）。 */
  function overflowAftershock(key, nowMs = Date.now()) {
    const asc = promptOverflowAscendAt.get(key);
    if (!asc) return null;
    const since = nowMs - Number(asc.at || 0);
    if (!Number.isFinite(since) || since < 0 || since >= PROMPT_OVERFLOW_AFTERSHOCK_MS) return null;
    return { since, toTier: asc.toTier };
  }
  scope.overflowAftershock = overflowAftershock;

  // ── 降级状态落盘（2026-11-01）────────────────────────────────────────
  // 之前 cursor/demotedAt 全在内存：桥接一重启就清零，高峰期每次重启都要
  // zhipu→hy3，全是重启后重走的）。落盘后重启恢复原档位。
  scope.MODEL_CHAIN_STATE_PATH = path.join(scope.STATE_DIR, 'model-chain-state.json');
  // 健康层落盘节流：每次成功/失败都写盘太频繁（一次对话几十次），30 秒一次足够，
  // 反正丢了最多重学半分钟。测试沙箱里没有这个函数，recordTierOutcome 会用
  // typeof 探测后跳过，不影响离线用例。
  scope.tierHealthSavedAt = 0;
  // scheduleTierHealthSave 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 链的「指纹」：provider/model 顺序一旦变化，旧光标的下标含义就全变了，
  // 只能作废重来（否则会出现「光标=6、链只有3档」这种越界遗留，见 modelChainIndexOf 注释）。
  // chainSignature 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 热重载后的链光标校验（2026-11-15）。
  // 启动路径有这套校验（见 loadModelChainState 的「链结构变了 → 下标不可信」），
  // 但**热重载路径没有**：改完链以后内存光标还是旧下标，含义已经完全错位。
  // 而链上又没有「降级到期自动回链头」的机制（MODEL_CHAIN_RESTORE_MS 只用于
  // 「跳过最近刚失败过的档」），所以一旦错位就是**永久**错位：只能靠重启桥接自愈。
  // 实测代价：私聊链首从 hfapi 换成 codearts 后，她一整晚都还在 router/loomy-glm 上答话，
  // 而日志里看不出任何异常（选档是「合法」的，只是永远不选链头）。
  // 只在链结构真的变了才回零 —— 无关配置改动（改白名单、改情绪参数）不该把正常降级档位白扔掉。
  // 函数体已搬到 src/bridge-revalidate-chain-cursors.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.revalidateChainCursorsImpl = null;
  // revalidateChainCursors 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 本人付费账号：任何 per-key 专用链耗尽后的「续接段」都不得落到这里。
  // 10-30 老大定的红线「私聊永不扣本人余额」，优先级高于 11-02 的自动降级不断链。
  //
  // ⚠️ 2026-11-05 01:38：这行原本在 loadModelChainState() **之后**，于是恢复降级档位时
  // 调用 resolveModelChain → 走到私聊专用链分支 → 读这个常量直接 TDZ 崩
  // （「Cannot access 'SELF_PAID_PROVIDERS' before initialization」），
  // 整段恢复被 catch 吞掉、所有 key 的下标打回链头。必须声明在使用点之前。
  const __stageDestruct2 = createModelChainState({
    smartRegulateCfg: scope.smartRegulateCfg,
    resolveModelChain: scope.resolveModelChain,
    chainSignature: scope.chainSignature,
    schedulePromotionExpiry: scope.schedulePromotionExpiry,
    MODEL_CHAIN_STATE_PATH: scope.MODEL_CHAIN_STATE_PATH,
    isProtectedProvider: scope.isProtectedProvider,
    VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS,
  }); const { loadModelChainState } = __stageDestruct2; ({ saveModelChainState: scope.saveModelChainState } = __stageDestruct2);
  const SELF_PAID_PROVIDERS = new Set(['deepseek-account']);
  // 2026-12-22：loadModelChainState() 已下移到 resolveModelChainBase 装配之后。
  // 它内部会走 resolveModelChain → rawChain → scope.resolveModelChainBase；
  // 早调必炸「scope.resolveModelChainBase is not a function」，整段降级档位恢复被
  // catch 吞掉、所有 key 打回链头（与下面 SELF_PAID_PROVIDERS 的 TDZ 是同一个病）。

  // 限免额度到期自动撤档：返回要剔除的档名集合（null = 未到期 / 没配）。
  // 收口在 resolveModelChainBase 的返回处，链指纹、选档、升降级、群聊禁付费全部同步收敛。
  // 函数体已搬到 src/bridge-expired-limited-free-tiers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let expiredLimitedFreeTiersImpl = null;
  function expiredLimitedFreeTiers(...args) {
    if (!expiredLimitedFreeTiersImpl) expiredLimitedFreeTiersImpl = createExpiredLimitedFreeTiers({ logThrottled: logThrottled, chainPolicy: scope.chainPolicy });
    return expiredLimitedFreeTiersImpl(...args);
  }
  function dropExpiredLimitedFree(chain) {
    const expired = expiredLimitedFreeTiers();
    return expired ? chain.filter((e) => !expired.has(`${e.provider}/${e.model}`)) : chain;
  }



  ({ resolveModelChainBase: scope.resolveModelChainBase } = createChainResolve({
    dropExpiredLimitedFree,
    cfg: scope.cfg,
    SELF_PAID_PROVIDERS,
  }));
  // 函数体已搬到 src/bridge-load-manual-pins.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.loadManualPinsImpl = null;
  // loadManualPins 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // manualPinOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-set-manual-pin.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.setManualPinImpl = null;
  // setManualPin 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 「桥接上一次真正设进去的模型」按 key 落盘：桥接重启后仍能判出「这不是我设的」。
  // 只记 bridge 自己 selectModel 成功后的实际值（识图 twin 记 twin 本身，避免误判）。


  // 函数体已搬到 src/bridge-apply-pinned-chain.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.applyPinnedChainImpl = null;
  // applyPinnedChain 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.SESSION_MODEL_READ_TTL_MS = 20_000;
  // 函数体已搬到 src/bridge-read-session-model.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.readSessionModelImpl = null;
  // readSessionModel 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /**
   * 唤醒前判一次：这个会话现在的模型，还是不是桥接上次设进去的那个？
   * 不是 = 老大在桌面手动换了 → 记「今天不回切」的钉子。检测本身绝不抛错、不阻塞聊天。
   */
  // 函数体已搬到 src/bridge-detect-manual-model-change.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.detectManualModelChangeImpl = null;
  // detectManualModelChange 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 2026-12-08 老大口径：WorkBuddy / Trae / MiniMax 的积分只作个人额度，不参与聊天。
  // 配置侧已写进 modelAllocationNote，这里是运行时兜底：即使有人误把它们写进链也选不到。
  // 2026-12-14 23:5x 口径变更（老大令「把 workbuddy 的那个接给私聊链用」）：本机
  // /srv/WorkBuddy2API 的 codebuddy 反代已实测能出话（8789 号 3.9s 回「收到」），
  // 故从本名单移除 workbuddy —— 只放开聊天链准入，是否真被选到仍由链序/窗口（159600）/
  // 冷却隔离决定。trae / minimax 维持原口径不动。
  const CHAT_EXCLUDED_PROVIDERS = new Set(['trae', 'minimax']);
  scope.chatEligibleTier = (e) => !CHAT_EXCLUDED_PROVIDERS.has(String(e?.provider || '').toLowerCase());
  // 2026-12-22（根修）：有效链打印 / 降级档位恢复必须晚于 chatEligibleTier ——
  // resolveModelChain 内部是 rawChain().filter(chatEligibleTier)，本行之前它是 undefined，
  // 会出现启动必报「有效链打印失败：S[name] is not a function」。
  // 函数体已搬到 src/bridge-resolve-model-chain.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveModelChainImpl = null;
  // 2026-12-22 审查（bridge-stage-03.js:587）：诊断要放在 impl 重置之后跑 ——
  // 否则它用的是 wiring-01 早先生成的旧 impl；旧 impl 里按值快照的依赖若还没赋值就是 undefined。
  // 此时 resolveModelChainBase（上方 createChainResolve 赋值）与 chatEligibleTier 都已就位。
  loadModelChainState();
  // resolveModelChain 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-model-chain-index-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.modelChainIndexOfImpl = null;
  // modelChainIndexOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 上下文体积感知选档（2026-11-04）────────────────────────────────────────
  // 事故：私聊每次唤醒都落到 chain[2] zhipu/glm-4.5-flash（131072），而实测单次请求
  // 输入已经涨到 126,962（97%），下一条消息必然 1261。老逻辑只在「已经 1261 之后」
  // 才用窗口感知去纠正 —— 等于每条消息都要先白撞一次墙，撞完才升到 1M 档；
  // 更糟的是这一撞若被判两次，会顺手把会话退役（失忆）。
  //
  // 这里把窗口判断提前到「选档」环节：
  //   ① cursor 档自己装得下 → 一律保持不动（避免档位来回跳，破坏缓存命中）
  //   ② 装不下 → 往后找第一个装得下的可用档
  //   ③ 后面都装不下 → 取窗口最大的可用档（总比塞进已知装不下的档强）
  // ctx 未知（新 key / 还没计量）时完全保持原行为。
  // 函数体已搬到 src/bridge-chain-index-for-context.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.chainIndexForContextImpl = null;
  // chainIndexForContext 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 并发感知分档（2026-11-07，用户要求「根据会话情况实时调配」）───────────────
  // 为什么需要单独一层：桥接是「每个 QQ 会话一个回合」并行的。旧选档只看
  // 健康分 / 隔离 / 窗口，**从不看这一档此刻被几个会话占着**。而智谱免费 Flash
  // 这类档的并发上限只有个位数——私聊 + 群聊一起唤醒时同时压到同一档，必撞
  // 1302「您的账户已达到速率限制」→ 白等冷却 → 降级重试。用户看到的就是
  // 「模型不够分、运行一直出错」（2026-11-07 01:15–01:25 实测 1302 六次）。
  //
  // 口径（与 smartRegulate 同一套硬约束）：
  //   ① 只「避让」不「抢占」：目标档满了就往后顺延，绝不去抢别人正在用的档；
  //   ② 整条链都满 → 保持原档，不假装有位置（让上游限流自然处理，强过瞎跳档）；
  //   ③ 撞过限流的档按比例收紧（保留 1/4，最少 1 路）并冷却，冷却过后自动放开（自适应上限）。
  scope.TIER_CONCURRENCY_DEFAULT = 2;
  scope.TIER_CONCURRENCY_ACTIVE_MS = 45_000; // 与 anyTurnInFlight 同口径：45s 内有事件算「正在用」
  // 清单重算周期。必须**短于** 45s 活跃窗口，否则「刚空出来」要等下一轮才反映；
  // 也不能太密——每次只是算 Map + 一次字符串比较，15s 足够，且变了才写盘。
  scope.TIER_SELECTION_TICK_MS = 15_000;
  scope.TIER_CONCURRENCY_PENALTY_MS = 10 * 60_000;
  scope.CONCURRENCY_MOVE_DWELL_MS = 30_000;
  // 2026-12-15（防堵车）：防抖只防「来回抖」，不防「该往前走」。
  // 原来挪过一次就 30 秒不挪，可挪到的那个档可能也满是 —— 那就白堵半分钟。
  // 社区口径（ferro-labs ai-gateway 的 attempt 级 failover、TrueFoundry 的 least-loaded
  // 每请求重算）都是按实时负载决策，不给这种硬阻尼。这里改成只限频：每 key 每分钟最多挪 3 次。
  scope.CONCURRENCY_MOVE_MAX_PER_MIN = 3;
  // 2026-11-24：撞限流不再一刀切到 1。官方标称上限（如 zhipu 30）远高于实测安全值，
  // 30→1 把可用并发掐得比改造前的 2 还低，群聊排队更严重。按比例收敛到 1/4（30→8），
  // 只对本来就低的配置（2→1）保持原自保力度。
  const CONCURRENCY_TIGHTEN_DIVISOR = 4;
  scope.tightenedConcurrencyLimit = (cur) => Math.max(1, Math.ceil(Number(cur) / CONCURRENCY_TIGHTEN_DIVISOR));
scope.concurrencyMoveLog = new Map(); // key -> [ts…]（最近 60s 真正挪过的时刻，配合 MOVE_MAX_PER_MIN 限频）

  // ── 链条请求频率闸（2026-12-05）─────────────────────────────────────────
  // 并发闸只管「同时在途几路」，频率闸管「一分钟内发了多少」。config 里
  // providerLimits.*.rpm 长期只是登记口径、不真限流，密集投递 / 补投风暴 /
  // 多会话同厂撞车都可能把账号打到 429。这里给链条加一道真正生效的频率维。
  scope.chainRate = createRateLimiter(() => Date.now());
  scope.RATE_MOVE_DWELL_MS = 60_000; // 因频率顺延后 60s 内不再抖

  /**
   * 频率维度最后一道闸：目标档/厂这分钟的额度用尽 → 顺延到链上第一个还有额度的档。
   * 只顺延、不硬等（硬等会把整条链拖慢；链上还有别的厂就让它顶上）。
   * 整条链都满才原样返回，由调用方自然排队等待窗口滚动。
   */
  // 函数体已搬到 src/bridge-avoid-rate-limited-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.avoidRateLimitedTierImpl = null;
  // avoidRateLimitedTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 真发一次请求后记账（档 + 厂各一笔）；只在 prompt 投递成功前调用。 */
  function recordChainRequest(tier, provider) {
    try { scope.chainRate.record({ tier, provider, cfg: scope.cfg }); } catch { /* 记账失败不影响发送 */ }
  }
  scope.recordChainRequest = recordChainRequest;

  /**
   * 2026-12-08（A-P2 埋点）：会话层每次选档后留一条影子记录，写进
   * gateway-decisions.jsonl（source=session）。这样不切流量也能拿到私聊/群聊样本，
   * 用来跟网关的 shadowPick 对照；只记档名，不记消息内容。
   */
  // 函数体已搬到 src/bridge-log-session-pick-shadow.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
   // 活视图：给 bridge-stage-03b.js 用的 main 作用域
   let runStage03bView = null;
   const getRunStage03bView = () => {
     if (!runStage03bView) {
       runStage03bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
     pickUpgradeTarget, smartRegulate,
       }));
     }
     return runStage03bView;
   };
   if (await stageNS03b.runStage03b({ scope: getRunStage03bView() })) return;
function roomTokenKey() {
    const configured = String(scope.cfg.socialV2?.roomTokenKey ?? '').trim();
    if (/^(group|private):\d+$/.test(configured)) return configured;
    return scope.cfg.ownerQQ ? `private:${scope.cfg.ownerQQ}` : '';
  }
  scope.roomTokenKey = roomTokenKey;

  scope.smartRegulate = smartRegulate;
  // evaluateUpgradeAll 局部函数只传给 quota-monitor，之前漏挂 scope → 白盒 h.evaluateUpgradeAll 取不到
  // （test-modelchain-policy 118 行 `evaluateUpgradeAll is not a function`）。懒装配引用，无副作用。
  scope.evaluateUpgradeAll = evaluateUpgradeAll;
  return false;
}
