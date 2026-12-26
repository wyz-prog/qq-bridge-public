import * as stageNS07b from './bridge-stage-07b.js';
import { default as path } from 'node:path';
import { createSummarizeAndPurgeSlangSessions } from './bridge-slang-session-purge.js';
import { listDshSessionDirs, appendJsonLine, lastJsonLineMatches } from './bridge-io-utils.js';
import { summarizeSessionRecord } from './session-summary.js';
import { log, logThrottled } from './bridge-log.js';
import { locateSlangSessionFile, publicSlangEntry, noteModelMessagesV2 } from './bridge-islands-peel-1.js';
import { createNoteSlangResearchFailure } from './bridge-note-slang-research-failure.js';
import { createRunSlangResearch } from './bridge-run-slang-research.js';
import { createRunSlangResearchBatch } from './bridge-run-slang-research-batch.js';
import { buildResearchPrompt, parseResearchJson, SLANG_STATUS, buildSlangContext } from './slang/slang-learner.js';
import { createMaybeQueueSlangExtraction } from './bridge-maybe-queue-slang-extraction.js';
import { createFeedSlangWindow } from './bridge-feed-slang-window.js';
import { truncateText, mdToPlain } from './md-to-plain.js';
import { createAllowSlangSubmit } from './bridge-allow-slang-submit.js';
import { createConfirmedSlangListV2 } from './bridge-confirmed-slang-list-v2.js';
import { createScopeCfg } from './bridge-scope-cfg.js';
import { createWithSlangContext } from './bridge-with-slang-context.js';
import { NodeApiClient } from './dsh/dsh-client.js';
import { createFetchModelCatalog } from './bridge-fetch-model-catalog.js';
import { createPersistTurnStarts } from './bridge-persist-turn-starts.js';
import { default as fs } from 'node:fs';
import { preSleepWaitMs } from './social/social-wake-rules.js';
import { resolvePriceTable } from './model-prices.js';
import { createTokenLedger } from './token/token-ledger.js';
import { createTierQuality } from './tier/tier-quality.js';
import { createGroupBudgetReader } from './group-budget.js';
import { resolveFoodConfig, readTodayFeed, sumFeedYuan, appendFeedEntry, countBegsToday, planBeg, begLicenseActive, begCooldownRemain, buildBegLine, describeCooldown, buildPrivateBegLine } from './food-bank.js';
import { createTodayFeed } from './bridge-today-feed.js';
import { createBalanceGuardReader, resolveStopThreshold, shouldStopForBalance } from './balance-guard.js';
import { createGroupBudgetOf } from './bridge-group-budget-of.js';
import { createTryOpenBegLicense } from './bridge-try-open-beg-license.js';
import { createBegCooldownRemainOf } from './bridge-beg-cooldown-remain-of.js';
import { createBuildBegHintLine } from './bridge-build-beg-hint-line.js';
import { createBuildPrivateBegHintLine } from './bridge-build-private-beg-hint-line.js';
import { recentMentionsFoodOrMoney } from './bridge-text-utils.js';
import { createIsBalanceStopped } from './bridge-is-balance-stopped.js';
import { createDeliverPromptNow } from './bridge-deliver-prompt-now.js';
import { buildLearnedContextBlock } from './sleep-reflect-lib.js';
import { planPerceptionInjection } from './offline-rollup-lib.js';
import { queued, visionBorrowed } from './bridge-state.js';
// 阶段函数：runStage07（原 D:/qq-bridge-split/src/bridge.js L5673~L7170，共 1498 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage07(scope) {
scope.SLANG_SUMMARY_FILE = path.join(scope.STATE_DIR, 'slang-session-summaries.jsonl');
  scope.SLANG_PURGE_MANIFEST = path.join(scope.STATE_DIR, 'slang-sessions-purged.jsonl');


  /** 找一个黑话会话的投影文件；找不到返回 null。 */



  /**
   * 单条黑话会话「摘要入库 → 回读校验 → 删除」。给「会话刚作废」的那条路径用。
   * 失败只记日志，绝不影响主流程 —— 它本质是一个清理动作，不是业务链路的一环。
   */
  // 函数体已搬到 src/bridge-summarize-and-delete-slang-session.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.summarizeAndDeleteSlangSessionImpl = null;
  // summarizeAndDeleteSlangSession 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 从 slangEntries 生成「词 → 释义」表，给摘要补上已知含义（1549 条里仅 37 条有释义，有多少补多少）。 */
  // 函数体已搬到 src/bridge-build-slang-meaning-map.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildSlangMeaningMapImpl = null;
  // buildSlangMeaningMap 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 黑话会话：**先摘要入库，再删除**（2026-10-30 老大明确授权：黑话类会话可以删，
   * 但删除前必须留下摘要和总结）。
   *
   * 顺序是不可协商的，因为它不可逆：
   *   读会话 → 生成摘要 → 摘要 append 落盘 → **回读校验通过** → 写删除清单 → 才删文件。
   * 任何一步失败就停在原地，绝不「先删再说，摘要待补」。
   *
   * 为什么摘要不用 LLM：这些会话的产出本来就是结构化 JSON（提取轮回 `[{content}]`、
   * 考究轮回 `[{content, meaning, usage}]`），解析它等于把知识原样蒸馏出来；调模型只是
   * 换个说法，还要额外承担花钱 / 联网失败 / 结果不稳定的代价。见 src/session-summary.js。
   *
   * 安全边界：默认 dryRun；只碰 `state/slang-agent` 工作区；跳过当前活跃会话、
   * 跳过黑话学习器正在用的那个会话、跳过过新的；限量 + 逐条留痕。
   */
  // 函数体已搬到 src/bridge-slang-session-purge.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let summarizeAndPurgeSlangSessionsImpl = null;
  async function summarizeAndPurgeSlangSessions(...args) {
    if (!summarizeAndPurgeSlangSessionsImpl) summarizeAndPurgeSlangSessionsImpl = createSummarizeAndPurgeSlangSessions({ listDshSessionDirs: listDshSessionDirs, summarizeSessionRecord: summarizeSessionRecord, appendJsonLine: appendJsonLine, lastJsonLineMatches: lastJsonLineMatches, log: log, locateSlangSessionFile: locateSlangSessionFile, readArchivedSessionIds: scope.readArchivedSessionIds, withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, buildSlangMeaningMap: scope.buildSlangMeaningMap, SLANG_SUMMARY_FILE: scope.SLANG_SUMMARY_FILE, SLANG_PURGE_MANIFEST: scope.SLANG_PURGE_MANIFEST, api: scope.api, state: scope.state, SLANG_SESSION_FILE: scope.SLANG_SESSION_FILE, STATE_DIR: scope.STATE_DIR });
    return summarizeAndPurgeSlangSessionsImpl(...args);
  }
  scope.summarizeAndPurgeSlangSessions = summarizeAndPurgeSlangSessions;

  // 函数体已搬到 src/bridge-invalidate-slang-learner-session.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.invalidateSlangLearnerSessionImpl = null;
  // invalidateSlangLearnerSession 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 函数体已搬到 src/bridge-wait-learner-turn.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.waitLearnerTurnImpl = null;
  // waitLearnerTurn 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-slang-run.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.runSlangExtractionImpl = null;
  // runSlangExtraction 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 黑话研究轮：分批 + 失败退避 ────────────────────────────────────────
  //
  // 2026-10-30 实测缺陷：黑话**提取**轮几乎全成功，**研究**轮（联网考究）却持续失败，
  // 形态是「等待学习会话 turn 超时(120000ms)」与「turn error」交替出现。
  //
  // 根因（从 prompt 与工具能力反推，与日志形态吻合）：
  //   buildResearchPrompt 要求模型对**每个**候选做 web_search + 1~2 次 web_fetch，
  //   而 web_fetch 单次回传正文上限 50000 字符。一次提取命中 16 个新词时，
  //   一个 turn 要串行跑 16 轮「搜索+抓全文」，还要把十几万字符塞进上下文 ——
  //   120 秒必然超时，或把会话上下文撑爆成 turn error。
  //
  // 更糟的是失败后 **`slangResearchingIds` 被清掉**，下一轮 study tick 又挑中同样这一批，
  // 拿同样的批量再撞一次墙 —— 死循环，每几分钟烧一个会话（这正是之前
  // 「黑话会话作废 → 摘要入库 → 删除」被反复触发的原因，产出却只有候选没有释义）。
  //
  // 所以修法三条一块上：
  //   1. 分批：单轮最多 `researchBatchSize`（默认 3）个候选，多的排下一批 —— 治根因；
  //   2. 退避：失败的候选按指数退避冷却，连败 `researchMaxFails`（默认 5）次就放弃这只词，
  //      不做无望重试；退避只落在内存里，重启即清零（重启本来就该重试一次）；
  //   3. 可观测：失败日志带上失败批次与词表，不再只有一句干瘪的 `error`。
  const slangResearchBackoff = scope.APP_STATE.slang.slangResearchBackoff;
  function slangResearchBatchSize() {
    const n = Number(scope.cfg.slang?.researchBatchSize);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 8) : 3;
  }
  function slangResearchMaxFails() {
    const n = Number(scope.cfg.slang?.researchMaxFails);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
  }
  function slangResearchBackoffMs(fails) {
    const base = Number(scope.cfg.slang?.researchBackoffBaseMs) || 10 * 60 * 1000;
    return Math.min(Math.max(60_000, base) * 2 ** Math.max(0, fails - 1), 6 * 3600 * 1000);
  }
  // 函数体已搬到 src/bridge-note-slang-research-failure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let noteSlangResearchFailureImpl = null;
  function noteSlangResearchFailure(...args) {
    if (!noteSlangResearchFailureImpl) noteSlangResearchFailureImpl = createNoteSlangResearchFailure({ log: log, slangResearchBackoffMs, slangResearchMaxFails, slangResearchBackoff });
    return noteSlangResearchFailureImpl(...args);
  }

  // 函数体已搬到 src/bridge-run-slang-research.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let runSlangResearchImpl = null;
  async function runSlangResearch(...args) {
    if (!runSlangResearchImpl) runSlangResearchImpl = createRunSlangResearch({ slangResearchMaxFails, slangResearchBatchSize, runSlangResearchBatch, cfg: scope.cfg, dshReady: scope.dshReady, slangResearchingIds: scope.slangResearchingIds, slangResearchBackoff });
    return runSlangResearchImpl(...args);
  }
  scope.runSlangResearch = runSlangResearch;

  // 函数体已搬到 src/bridge-run-slang-research-batch.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let runSlangResearchBatchImpl = null;
  async function runSlangResearchBatch(...args) {
    if (!runSlangResearchBatchImpl) runSlangResearchBatchImpl = createRunSlangResearchBatch({ logThrottled: logThrottled, log: log, buildResearchPrompt: buildResearchPrompt, parseResearchJson: parseResearchJson, ensureSlangLearnerSession: scope.ensureSlangLearnerSession, noteSlangResearchFailure, waitLearnerTurn: scope.waitLearnerTurn, saveSlangStore: scope.saveSlangStore, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession, slangResearchingIds: scope.slangResearchingIds, modelPausedUntil: scope.modelPausedUntil, modelPauseReason: scope.modelPauseReason, api: scope.api, cfg: scope.cfg, slangEntries: scope.slangEntries, slangResearchBackoff , getModelPausedUntil: () => scope.modelPausedUntil, getModelPauseReason: () => scope.modelPauseReason, getSlangEntries: () => scope.slangEntries });
    return runSlangResearchBatchImpl(...args);
  }

  // 函数体已搬到 src/bridge-maybe-queue-slang-extraction.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let maybeQueueSlangExtractionImpl = null;
  function maybeQueueSlangExtraction(...args) {
    if (!maybeQueueSlangExtractionImpl) maybeQueueSlangExtractionImpl = createMaybeQueueSlangExtraction({ queueSlangTask: scope.queueSlangTask, runSlangExtraction: scope.runSlangExtraction, cfg: scope.cfg, dshReady: scope.dshReady, slangExtractionCooldowns: scope.slangExtractionCooldowns, slangWindows: scope.slangWindows });
    return maybeQueueSlangExtractionImpl(...args);
  }
  scope.maybeQueueSlangExtraction = maybeQueueSlangExtraction;

  // 黑话学习素材入口：群聊普通消息进入滚动窗口（命令/角色控制语不学；
  // 只学当前消息自己的文字，不学引用原文）。一代/二代共用。
  // 函数体已搬到 src/bridge-feed-slang-window.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let feedSlangWindowImpl = null;
  function feedSlangWindow(...args) {
    if (!feedSlangWindowImpl) feedSlangWindowImpl = createFeedSlangWindow({ truncateText: truncateText, maybeQueueSlangExtraction: scope.maybeQueueSlangExtraction, cfg: scope.cfg, slangWindows: scope.slangWindows });
    return feedSlangWindowImpl(...args);
  }
  scope.feedSlangWindow = feedSlangWindow;

  // AI 提交黑话候选的限频：防止单个会话在短时间内刷大量候选。
  // 函数体已搬到 src/bridge-allow-slang-submit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let allowSlangSubmitImpl = null;
  function allowSlangSubmit(...args) {
    if (!allowSlangSubmitImpl) allowSlangSubmitImpl = createAllowSlangSubmit({ slangSubmitTimes: scope.slangSubmitTimes });
    return allowSlangSubmitImpl(...args);
  }
  scope.allowSlangSubmit = allowSlangSubmit;

  // 返回给 AI 的“公开黑话条目”（只含安全展示字段，不泄露内部字段）。
  //
  // 刻意**不含 evidence**：证据行的形状是 `{ key, sender, text, time }`，
  // 其中 text 是提交该词条的那个会话里的消息片段、key 是那个会话的名字。
  // 黑话库是全群共享的，带上 evidence 就等于让 A 群的 AI 读到 B 群的会话名和原话。
  // 控制台要证据走 `GET /api/slang`（原始条目，含 evidence，仅控制台可达）。


  // 已确认黑话的公开列表（按出现次数排序，最多 injectMax 条）。
  // 函数体已搬到 src/bridge-confirmed-slang-list-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let confirmedSlangListV2Impl = null;
  function confirmedSlangListV2(...args) {
    if (!confirmedSlangListV2Impl) confirmedSlangListV2Impl = createConfirmedSlangListV2({ SLANG_STATUS: SLANG_STATUS, publicSlangEntry: publicSlangEntry, cfg: scope.cfg, slangEntries: scope.slangEntries });
    return confirmedSlangListV2Impl(...args);
  }
  scope.confirmedSlangListV2 = confirmedSlangListV2;

  /**
   * 注入分档：按会话类型（群聊 / 私聊）取同一类配置项。
   *
   * 为什么要有这个：注入 prompt 的各段有的是**群聊专属**的（黑话表讲的是群里的话、
   * 参与度参考数的是群友），塞进私聊既是场景错位又是纯浪费——实测私聊一次唤醒
   * 里黑话表占 1072 字、参与度参考 61 字，两段加起来比整个【本次消息快照】的四分之一还多。
   *
   * 配置层级（后者覆盖前者，缺项不连带清零）：
   *   scope.default[name]  →  群私共用默认
   *   scope.group[name]    →  只给群聊
   *   scope.private[name]  →  只给私聊
   *   scope[name]          →  最上层，等同于 default（保留旧写法兼容）
   *
   * 只认 key 前缀：group: / private:，其它（如未来的频道）落到 scope.default。
   */
  // 函数体已搬到 src/bridge-scope-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scopeCfgImpl = null;
  function scopeCfg(...args) {
    if (!scopeCfgImpl) scopeCfgImpl = createScopeCfg({ cfg: scope.cfg });
    return scopeCfgImpl(...args);
  }
  scope.scopeCfg = scopeCfg;

  // 函数体已搬到 src/bridge-with-slang-context.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let withSlangContextImpl = null;
  function withSlangContext(...args) {
    if (!withSlangContextImpl) withSlangContextImpl = createWithSlangContext({ buildSlangContext: buildSlangContext, log: log, scopeCfg: scope.scopeCfg, cfg: scope.cfg, slangEntries: scope.slangEntries });
    return withSlangContextImpl(...args);
  }
  scope.withSlangContext = withSlangContext;

  if (!scope.cfg.allow.private.length && !scope.cfg.allow.groups.length && scope.cfg.allowAllWhenEmpty) {
    log('⚠️  白名单为空且 allowAllWhenEmpty=true：将转发所有私聊/群聊消息给 agent');
  } else if (!scope.cfg.allow.private.length && !scope.cfg.allow.groups.length) {
    // 否则这是一个「静默无响应」陷阱：消息全被丢弃，用户只看到 QQ 上毫无反应。
    log(`⚠️  白名单为空且 allowAllWhenEmpty=false：不会响应任何 QQ 消息。请在 config.json 填 allow.private / allow.groups，或在控制台 http://127.0.0.1:${scope.cfg.consolePort} 填写白名单`);
  }
  // 未配置管理员 QQ 时，一串功能会「静默失灵」：审批永远无法被回答（agent 一直等到超时）、
  // 管理命令全部被拒、封闭 agent 模式实际不可达。这里在启动日志里说清楚，避免排查时误判。
  if (!scope.cfg.ownerQQ) {
    log('⚠️  未配置 ownerQQ：审批/管理命令/封闭 agent 模式将全部不可用。请在 config.json 或控制台「访问与安全」页填写管理员 QQ');
  }
  if (scope.cfg.socialV2?.voice?.allowAbsolutePath === true) {
    // 该开关曾经允许 AI 发送语音库之外的任意本机音频文件（prompt injection 可用来外发文件）。
    // 现在无论开关如何，AI 通道都只接受语音库内的文件；这里提示它已经不再放宽边界。
    log('ℹ️  socialV2.voice.allowAbsolutePath=true 已不再放宽 AI 通道：AI 发的语音始终只允许来自语音库（库外文件请用语音工具/CLI 发送）');
  }

  // DSH 侧
  scope.api = new NodeApiClient(scope.cfg.dsh.baseUrl, undefined, {
    token: scope.cfg.dsh.authToken,
    // true=用户在 config.json 里显式填的；false=从日志猜的。猜来的不优先于离线铸造。
    tokenExplicit: scope.cfg.dsh.authTokenExplicit === true,
    header: scope.cfg.dsh.authHeader,
    prefix: scope.cfg.dsh.authPrefix,
    // 默认只允许把 launch token 交给回环地址；远程 DSH 需要显式 opt-in（见 dsh-client.ensureAuth）。
    allowRemote: scope.cfg.dsh.allowRemote === true
  }, (msg) => log(msg));
  // DSH 的模型目录 RPC：0.1.5 是 `session/modelCatalog`。**不能走基类门面**
  // `api.sessions.modelCatalog` —— 桥接钉住的 `@deepseek-ai/dsh-host-apiproxy@0.1.1-rc.2`
  // 的 sessions 门面里根本没有这个方法（只有 `models` → 已下线的 `session/models`），
  // 调用会抛 “api.sessions.modelCatalog is not a function”，让思考强度档位静默退回内置清单。
  // 这里直接用桥接自己覆写的 callUnary（它本来就是为「不依赖旧版客户端域方法」而存在的），
  // 并保留一次 `session/models` 回落以兼容更老的 DSH。
  scope.modelCatalogErrorLogged = scope.APP_STATE.turn.modelCatalogErrorLogged;
  // 函数体已搬到 src/bridge-fetch-model-catalog.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let fetchModelCatalogImpl = null;
  async function fetchModelCatalog(...args) {
    if (!fetchModelCatalogImpl) fetchModelCatalogImpl = createFetchModelCatalog({ api: scope.api });
    return fetchModelCatalogImpl(...args);
  }
  scope.fetchModelCatalog = fetchModelCatalog;
  scope.sendToolSucceededSessions = scope.APP_STATE.turn.sendToolSucceededSessions;
  // ── 回合作废（2026-11-10 追本溯源，一次修三个同源问题）─────────────────
  // 现场：11-09 21:00 前后 DSH 侧 QQ 工具面掉线（unknown tool / 会话令牌无效），
  // 且同一秒发生压缩规避换本子。桥把这类「工具不可用 / 会话已退役」的回合
  // 当成「模型忘调工具的正常零工具回合」去补救，于是同时爆发三个症状：
  //   ① 兜底转发把「桥把工具摘了、发不出去」的内部独白发到群 → 思考过程泄露；
  //   ② emptyTurn 纠偏重投又唤醒一轮 → 已回消息被重新回一次（私聊重复回复）；
  //   ③ 每轮 zero-send 都触发唤醒/折叠补发 → 空转自我增殖，积压 60 条，恢复后回复错位。
  // 根不是「某句独白没被正则抓住」，而是**回合归属/能力状态没有进入出站决策**。
  // 这里给回合打作废标记：作废后统一跳过兜底转发、纠偏重投、补确认已读、唤醒增殖。
  // 有界：turn/start 重置、turn/end 消费；退役会话不再有 start，故 add 时做上限清理。
  scope.voidedTurnSessions = scope.APP_STATE.turn.voidedTurnSessions;
  // 重连恢复的「在途回合」如果断线前已经开过口，就记在这里（2026-12-08）。
  //
  // 现场：turn 还在跑时事件流断开，重连后 collector 由快照重建，但
  // sendToolSucceededSessions 只活在内存里、那一刻已经空了 → 回合真正结束时被判
  // 「零工具、一条没发」→ 纠偏重投又生成一轮 → 对方收到同一句两次。
  // 键是 `${sessionId}:${turn}`（turn 号单调递增，不会误伤后续回合）；有界清理见 add 处。
  scope.restoredDeliveredTurns = scope.APP_STATE.turn.restoredDeliveredTurns;
  // 令牌失效自动补发（2026-11-20）：钥匙只随唤醒/后台提醒下发，会话一重建就轮换，
  // 模型手上那把过期后工具全 403，桥却只把回合作废、从不补发，只能等人手动推。
  // 这里按 key 记冷却，避免「一直失败一直补」的死循环。
  scope.tokenReissueAt = scope.APP_STATE.tool.tokenReissueAt;
  // 名字写错的自愈补发（2026-11-26）：unknown tool 里有一类**纯名字问题**——按需工具被加了
  // mcp__snowluma__ 前缀（preset 常驻规则教「一律加前缀」，对常驻工具对、对懒工具错）。
  // 旧行为是整回合作废，用户端表现为「她突然不吭声」；11-25 23:09 还复发了一次。
  // 现在只对「错误文本里能抠出 qq_* 名字」的补一次纠正，其余（非 qq_ 工具、权限拒绝）照旧作废。
  scope.toolNameReissueAt = scope.APP_STATE.tool.toolNameReissueAt;
  scope.toolNameReissueCount = scope.APP_STATE.tool.toolNameReissueCount;
  function markTurnVoided(sessionId, why) {
    if (!sessionId) return;
    if (scope.voidedTurnSessions.size > 200) scope.voidedTurnSessions.clear();
    scope.voidedTurnSessions.add(sessionId);
    log(`[reserved2] 回合作废标记 session=${sessionId} 原因=${why}（不兜底转发/不重投/不补确认已读）`);
  }
  scope.markTurnVoided = markTurnVoided;
  // ── 回合工具意图（2026-11-10 追本溯源：这才是群聊泄露的共同本源）─────────
  // 现场硬证据（state/tool-calls.jsonl，同一 session session-7f2857da…）：
  //   21:02:41 qq_mark_read 被「醒了就要出声」闸门拒 → 21:03:32 模型带
  //   allowSilent=true 再调一次并成功（**显式声明这轮不说话**）→ 21:03:50 桥把
  //   它的场景复盘正文「看了一圈，没啥非回不可的…」兜底转发了 3 条到群里。
  // 也就是说：模型工具面完全正常、且已经用工具说「收尾了」，桥却只因
  // 「没调发送工具」就判定成「模型忘调工具」，替它把正文发了出去。
  // 同一误判还导致：私聊发完表情 mark_read 收尾 → emptyTurn 纠偏重投又回一次；
  // 兜底转发算成 deliveredTurn → 折叠补发唤醒原因 → 积压、恢复后回复错位。
  // 结论：兜底转发的**契约边界**是「模型这回合什么工具都没调、真的忘了发」。
  // 只要模型调过 QQ 工具，正文就是内部独白，桥一律不代发；调过收尾类工具
  // （mark_read / set_wake_config）更是明确的静默声明，连纠偏重投都不能做。
  // 只记**成功**的工具调用：被闸门拒掉的 mark_read 不代表模型已收尾。
  scope.turnToolIntentNames = scope.APP_STATE.tool.turnToolIntentNames;
  scope.pendingIntentToolCalls = scope.APP_STATE.tool.pendingIntentToolCalls;
  // 兼容旧 mcp__snowluma__ 前缀与现在裸名（qq_say/tell_him 等自家插件工具）；
  // 聊天侧 QQ 通道早已换成裸名插件工具，只认前缀会把成功的 qq_say 漏出意图集，误判"没调工具"走兜底转发。
  scope.QQ_TOOL_RE = /^(?:mcp__snowluma__)?(qq_[a-z0-9_]+|tell_him)$/;
  scope.CLOSE_TOOL_RE = /^qq_(mark_read|set_wake_config)$/;
  // 2026-11-15：「只看没做」的工具集 —— mark_read 与纯查询/等待类。
  // 整轮只命中这些，说明她**一个字都没发**（正文里的答案还在独白里），
  // 此时不能按「显式收尾」放过，要交纠偏重投（见 turnOnlyLooked 的用法）。
  scope.LOOK_ONLY_TOOL_RE = /^qq_(mark_read|get_\w+|wait_for_messages|list_\w+|tool_\w+)$/;
  // 回合起始时间持久化（修复 issue #19：桥接进程重启后内存 Map 清空，
  // 重连恢复逻辑在下方 ~4674 行无条件把起始时间刷成 now → 僵尸回合被反复续命、
  // TURN_BUSY_LEASE_MS 永远不到期、会话永久判忙）。改为落盘到 state/turn-starts.json，
  // 重启后加载真实起始时间，重连恢复路径的 !has 判定将不再误刷新计时。
  const TURN_STARTS_FILE = path.join(scope.STATE_DIR, 'turn-starts.json');
  const _turnStartsData = scope.readJsonSafe(TURN_STARTS_FILE, {});
  let _turnStartsSaveTimer = null;
  // 函数体已搬到 src/bridge-persist-turn-starts.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let persistTurnStartsImpl = null;
  function persistTurnStarts(...args) {
    // 2026-12-17：v2TurnStartAt 必须是 getter。本函数首次被调用时正处在
    // `new PersistedTurnStartMap(...)` 构造过程中，scope.v2TurnStartAt 尚未赋值，
    // 按值注入会缓存 undefined → persist 抛 "is not iterable"。详见 bridge-persist-turn-starts.js。
    if (!persistTurnStartsImpl) persistTurnStartsImpl = createPersistTurnStarts({ fs: fs, get_v2TurnStartAt: () => scope.v2TurnStartAt, TURN_STARTS_FILE, get_turnStartsSaveTimer: () => _turnStartsSaveTimer, set_turnStartsSaveTimer: (v) => { _turnStartsSaveTimer = v; } });
    return persistTurnStartsImpl(...args);
  }
  // 规则本体在 social-wake-rules.js；这里只把闭包里的 cfg 喂进去，调用签名保持不变。
  function preSleepWaitMsV2(key) {
    return preSleepWaitMs(key, scope.cfg.socialV2?.wake ?? {});
  }
  scope.preSleepWaitMsV2 = preSleepWaitMsV2;

  class PersistedTurnStartMap extends Map {
    set(k, v) { const r = super.set(k, v); persistTurnStarts(); return r; }
    delete(k) { const r = super.delete(k); persistTurnStarts(); return r; }
    clear() { const r = super.clear(); persistTurnStarts(); return r; }
  }
  scope.v2TurnStartAt = new PersistedTurnStartMap(
    Array.isArray(_turnStartsData) ? [] : Object.entries(_turnStartsData || {})
  ); // sessionId -> timestamp：reserved2 turn 开始时间，用于判断是否“无行动”
  scope.toolCallNames = scope.APP_STATE.tool.toolCallNames;
  scope.pendingSendToolCalls = scope.APP_STATE.tool.pendingSendToolCalls;
  // 工具流水的「轮次/步号」（2026-11-12）。起因：老大问「这轮 6 步到底调了什么」，
  // 而 tool-calls.jsonl 里只有 time/key/tool，事后完全无法把一步步对回哪一轮，
  // 只能靠时间戳猜——11/04 那轮 208 万 token 的构成就是这么断掉的。
  // 语义说明：这是**桥内自洽**的序号，不是 DSH 的 turnId 后缀。
  //   · turn：同一 sessionId 内第几次 turn/start（单调递增，重连重放不会重复自增）；
  //   · step：本轮内第几次 tool/call（turn/start 归零）。
  // 之所以不直接用 DSH 的 turn 号：tool/call 帧里不保证带，拿不到就退回时间戳去重。
  scope.toolTurnSeq = scope.APP_STATE.tool.toolTurnSeq;
  scope.toolTurnKey = scope.APP_STATE.tool.toolTurnKey;
  scope.toolTurnStep = scope.APP_STATE.tool.toolTurnStep;
  scope.toolTurnRepeat = scope.APP_STATE.tool.toolTurnRepeat;
  scope.toolCallAxis = scope.APP_STATE.tool.toolCallAxis;
  // reserved2 防“忘记设置唤醒条件”：key -> 当前是否等待 AI 处理唤醒回合 / 本回合已更新唤醒配置 / 连续未设置次数
  scope.pendingWakeKeys = scope.APP_STATE.turn.pendingWakeKeys;
  /**
   * key -> 该 key 被标记为 pendingWake 的**首次**时刻。
   *
   * 为什么需要时间戳：pendingWakeKeys 原本只是个 Set，判断不了「卡了多久」——
   * 而卡死自愈恰恰需要这个信息（见 TURN_HARD_LIMIT_MS）。
   * 用 addPendingWakeKey / dropPendingWakeKey 维护，保证「首次标记」语义：
   * 重复投递不刷新时间戳（刷新会让永不休眠的会话永远达不到硬上限）。
   */
  scope.pendingWakeSince = scope.APP_STATE.turn.pendingWakeSince;
  /**
   * key -> 本回合（刚投递的这次唤醒）已经内联进快照、实际喂给模型的未读 seq 集合。
   *
   * 用途（2026-11-03 修「重复回 / 回旧话题」）：
   *   · deliverPromptNow 在快照被接受后写入；
   *   · replayPendingWakeReasonsV2 在回合结束补发时，凡是 seq 已在本回合投递过的，直接丢弃
   *     （不再因「未读水位没推进 / mark_read 没调用」而被当成未处理重新唤醒）；
   *   · 回合结束若 AI 已回复却漏调 mark_read，这里作为安全网把这些已投递 seq 自动补确认已读，
   *     防止陈旧未读滞留、被下一轮快照再次翻出来「回旧话题 / 重复回」。
   * 每次回合结束补发后即清空，只反映「当前这一轮」的投递。
   */
  scope.turnDeliveredSeqs = scope.APP_STATE.turn.turnDeliveredSeqs;
  // 连续「回合完成但无文本」计数（2026-11-04）：
  // 空回合意味着模型看过了却没输出。旧代码只打一行日志、不动水位，
  // 于是同一条未读被唤醒调度每 3 秒重投一次——实测空转 76 次，日志看着像坏了却没有报错。
  // 现在允许偶发一次（思考被截断等情况），连续第二次就推进水位，等同于「选择不接」。
  scope.emptyTurnStreak = scope.APP_STATE.turn.emptyTurnStreak;
  function addPendingWakeKey(key) {
    if (!scope.pendingWakeKeys.has(key)) scope.pendingWakeSince.set(key, Date.now());
    scope.pendingWakeKeys.add(key);
  }
  scope.addPendingWakeKey = addPendingWakeKey;
  function dropPendingWakeKey(key) {
    scope.pendingWakeKeys.delete(key);
    scope.pendingWakeSince.delete(key);
  }
  scope.dropPendingWakeKey = dropPendingWakeKey;
  // key -> 开始等待的时间戳（带租约）：正在执行 qq_wait_for_messages 长轮询的会话，防止同一会话并发挂起。
  // 存时间戳而不是单纯放进 Set，是因为 handler 中间任何异常都会跳过 finishWait ——
  // 那样这个 key 会被永远 429 掉（DSH 的 fetch 不会主动断开连接，req 'close' 也不会触发）。
  // sessionId -> 该会话最后一次收到 DSH 事件的时刻（判忙用，见 isConversationBusyV2）
  scope.turnLastEventAt = scope.APP_STATE.turn.turnLastEventAt;
  /**
   * 「回合还活着但多久没动静就算它死了」（2026-10-31 新增）。
   *
   * 取 wait.maxMs + 60s（默认 5 分钟）：她最长会挂 4 分钟的 qq_wait_for_messages，
   * 期间**没有任何事件**但回合确实活着，此时投递必然排队；超过 5 分钟没动静则可判定
   * turn/end 已丢（DSH 重启/网络断），必须放行，否则会话永久失声。
   */
  scope.TURN_EVENT_IDLE_BREAK_MS = (Math.round(Number(scope.cfg.socialV2?.wait?.maxMs) || 240000)) + 60 * 1000;
  scope.activeWaits = scope.APP_STATE.turn.activeWaits;
  // 单轮等待次数闸门（2026-11-15）：私聊实测一轮里能连续等 8~9 次、共 24~34 次工具调用，
  // 而码道（codearts）不上报上下文缓存、每步都按 14~18 万 token 全价重算 —— 一轮烧掉 200 万+。
  // 等待本意是「守着看还有没有追加消息」，3 次（默认）已覆盖约 3 分钟内的话；
  // 再等只是把同一段上下文重复喂给模型。超限后返回一个正常的「超时」结果，
  // 不抛错、不重试，让她按常规收尾；真有新消息会由唤醒机制重新叫醒。
  // 计数按 QQ 会话记账（同一会话串行），新回合开始由 trackTurnEvent 清零；
  // 另加 15 分钟时效兜底：万一 turn/start 丢了，也不会把这个会话永久钉在「已超限」。
  scope.turnWaitCounts = scope.APP_STATE.turn.turnWaitCounts;
  scope.MAX_WAITS_PER_TURN_DEFAULT = 3;
  scope.TURN_WAIT_COUNT_TTL_MS = 15 * 60_000;
  /**
   * 单次等待的租约上限：正常等待最长 = timeout 预算 + 静默窗口 + 5s 余量，
   * 这里给足余量；超过就认为上一次是异常退出留下的残留，允许新的等待接管。
   */
  scope.ACTIVE_WAIT_LEASE_MS = 15 * 60 * 1000;  /**
   * 「她正在 wait」算不算忙的判定期（2026-10-31 新增）。
   *
   * 背景：驻留回合里她会用 qq_wait_for_messages 挂着等新消息（最长 wait.maxMs，默认 4 分钟）。
   * 这段时间 DSH 侧回合**还在跑**，但桥接的回合租约（3 分钟）一过期就认为不忙，
   * 于是把新唤醒投递进去 —— DSH 收不下，只能排队，老大截图里那个
   * 「Cmd/Ctrl+Enter 插话发送全部排队消息」就是这么来的。
   *
   * 所以：只要她在 wait，就别再往里塞，消息留未读、等她 wait 返回自己看到。
   * 取值 = wait.maxMs + 60s 余量；超过就当作上次异常退出的残留，不再判忙
   * （残留会让她永久失声，宁可偶尔多投递一次）。
   */
  scope.ACTIVE_WAIT_BUSY_MS = (Math.round(Number(scope.cfg.socialV2?.wait?.maxMs) || 240000)) + 60 * 1000;
  /**
   * 回合判忙租约：只要 `turn/start` 的结束信号（turn/end）丢了，会话就会**永久**判忙，
   * 之后所有唤醒只进 pendingWakeReasons、QQ 上表现为「它不理我了」，只能重启（issue #11/#23/#26/#19）。
   *
   * 2026-10-27 实测调参（老大反馈「群聊偶尔说一句」）：
   * 原值 15 分钟太长。群里消息密度高（10-26 晚群内可达每分钟 1~2 条新消息），
   * 一个回合从读消息→思考→调工具→等回复→沉睡前观察跑完常常要 1~3 分钟；
   * 租约 15 分钟意味着**她上一轮还没收尾，后面所有 @/提问/拍一拍全被判 busy 暂存**——
   * 实测 10-27 晚 20 点单小时「会话繁忙，暂存唤醒原因」84 次，busyReason 清一色是 `turn`，
   * 表现就是「群友叫她，她偶尔才挤出一句」。
   *
   * 降到 3 分钟的依据与安全边界：
   *   · 正常回合 1~3 分钟 → 租约仍能覆盖绝大多数真实在跑的回合，不会误判空闲；
   *   · 最长工具调用（DSH 的 toolCallTimeoutMs ≈12 分钟）确实可能超过 3 分钟，
   *     但**过期不等于并发**：租约过期只是不再判忙，collector 仍保留、真回复照常 flush，
   *     且新唤醒只是「排队」，实际执行仍由 DSH 的 session 串行化 —— 见下两条注释。
   *   · turn/end 丢失导致永久判忙的原始问题，由 turnLeaseNoted 去重日志 + 重连恢复兜底，
   *     不再依赖这条长租约来掩盖。
   */
  scope.TURN_BUSY_LEASE_MS = 3 * 60 * 1000;
  scope.turnLeaseNoted = scope.APP_STATE.turn.turnLeaseNoted;
  /**
   * 回合**硬上限**：超过此时长仍没收到 turn/end，就判定回合已挂死，强制拆掉。
   *
   * 为什么软租约（3 分钟）不够 —— 2026-10-28 22:00 实测根因：
   *   · SnowLuma（QQ 网关）掉线时，进行中的回合拿不到 QQ 连接，消息发不出、
   *     DSH 侧收不到收尾信号 → turn/end 永远不来；
   *   · 而每次新唤醒投递都会 `pendingWakeKeys.add()` + `armPendingWakeLease()`
   *     （后者内部 clearTimeout 后重设 3 分钟），turn 的起始时间 v2TurnStartAt
   *     也会被重连恢复逻辑刷新 —— **两个租约被反复重置，永不到期**；
   *   · 结果就是该会话「永久判忙」：所有新唤醒全被塞进 pendingWakeReasons
   *     （上限 20 条），表现成「群聊任务堆积」，直到重启才解开。
   *   实测 2026-10-28 21:48:52 有个回合卡了整整 11 分钟才被 3 分钟租约放过一次，
   *   紧接着新唤醒又把它顶回 busy。
   *
   * 软租约只解决「单次卡住」，硬上限解决「被反复刷新」：只要回合超过硬上限，
   * 就无条件拆掉（清 busy 标记 + 停掉 DSH 侧挂死的工作），让会话恢复出声。
   * 8 分钟的依据：正常回合实测 60~90 秒，DSH 最长工具调用约 12 分钟但那是单次调用，
   * 整个回合连续跑满 8 分钟已远超合理范围，误杀风险可接受。
   *
   * 2026-10-30 上调：驻留回合改成「有人说话就一直待着、不设条数与时长上限」之后，
   * 一个健康的长驻留回合本身就可能跑十几二十分钟，8 分钟会把**正常的**热聊硬拆掉，
   * 反而制造堆积。所以改成可配 `socialV2.wake.turnHardLimitMs`，默认 60 分钟，
   * 只用来接住「QQ 掉线 / turn.end 丢了」的挂死回合；日常防「永久判忙」靠上面那条
   * 3 分钟的软租约（过期即不再判忙），不靠这条长上限。
   */
  scope.TURN_HARD_LIMIT_MS = Math.max(
    10 * 60 * 1000,
    Math.round(Number(scope.cfg.socialV2?.wake?.turnHardLimitMs) || 60 * 60 * 1000)
  );
  /**
   * pendingWake 标记的**卡死自愈上限**（2026-10-31 新增，独立于回合硬上限）。
   *
   * 与 TURN_HARD_LIMIT_MS 的区别：
   *   · TURN_HARD_LIMIT_MS 保护的是「一个健康的回合」，所以要长（默认 60 分钟）；
   *   · PENDING_WAKE_STUCK_MS 保护的是「别让会话失声」，所以要短（默认 4 分钟）。
   * 4 分钟的依据：正常回合实测 60~90 秒，长驻留回合同样会在每次发言前后产生 turn/end，
   * 不会让这个标记连续挂 4 分钟；真挂满 4 分钟基本可判定投递/turn-end链路已断。
   */
  scope.PENDING_WAKE_STUCK_MS = Math.max(
    60 * 1000,
    Math.round(Number(scope.cfg.socialV2?.wake?.pendingWakeStuckMs) || 4 * 60 * 1000)
  );
  scope.turnHardLimitNoted = scope.APP_STATE.turn.turnHardLimitNoted;
  const pendingWakeLeaseTimers = scope.APP_STATE.turn.pendingWakeLeaseTimers;
  scope.wakeConfigUpdatedKeys = scope.APP_STATE.turn.wakeConfigUpdatedKeys;
  scope.markReadCalledKeys = scope.APP_STATE.turn.markReadCalledKeys;
  // 中途插话（steer）观测账（2026-12-09）：只计数，不参与判定。
  // steer 条件很窄（只在一次 send 的多批间隔里、且在她最后一条发言之后新到才触发），
  // 日常可能几条日志都看不到；把累计次数接进 /api/status，排查「回合内到底接没接住插话」时
  // 不用翻整份 bridge.log。日志仍保持「触发才打一条」，不新增逐条打点。
  scope.steerStats = scope.APP_STATE.turn.steerStats = { captured: 0, messages: 0, lastAt: 0, lastKey: '' };
  scope.wakeConfigMissCount = scope.APP_STATE.turn.wakeConfigMissCount;
  // 「回了个寂寞」重试计数（2026-11-04）：回合结束但一条消息都没发（回声/纯标注），
  // 纠偏重投次数。上限 2 次，避免和弱模型互相刷回合。
  scope.emptyTurnRetryCount = scope.APP_STATE.turn.emptyTurnRetryCount;
  // ── 正文保底转发总开关（2026-11-12 改向，默认**关**）─────────────────────────
  // 为什么关：保底转发从 11-05 上线到 11-12，为「猜这段正文是不是要说的话」补了 7 轮正则
  // （打草稿 / 后台自述 / 英文独白 / 零未读自述 / 场景复盘 / 巡检汇报 / bootstrap 回执），
  // 每补一次换个股式又漏一次，累计实发 301 次，其中「长文照发」16 次。它的方法论是
  // 「用文本反推意图」，原理上做不完——文本里没有那个信息。
  // 改成：**正文 = 内部独白，永不代发**；要说话只能调 qq_send_message。
  // 零工具回合由下面的「纠偏重投」兜住（实测 85 次重投、180 秒内救回 75 次 ≈ 88%）。
  // 判定器已确认是硬独白（含工具名/mark_read/错误回显，或英文完成时回执）的，
  // 直接标读收尾、不进重投——那类文本让模型「再发一次」只会把同样的回执塞进工具里。
  // 开关保留而不是删代码：出问题能一行翻回去（config.socialV2.salvage.enabled=true）。
  scope.salvageEnabled = scope.cfg.socialV2?.salvage?.enabled === true;

  scope.reverse = scope.APP_STATE.session.reverse;
  for (const [key, sessionId] of Object.entries(scope.state.sessions)) scope.reverse.set(sessionId, key);
  // 新版 DSH 事件流需要显式 follow；启动时为已持久化的 QQ 会话补上。
  for (const sessionId of Object.values(scope.state.sessions)) scope.api.events.follow(sessionId);
  scope.sessionPromises = scope.APP_STATE.session.sessionPromises;
  /**
   * 同一 key 两次「创建会话尝试」之间的最小间隔（2026-10-31）。
   *
   * 为什么要节流：会话映射丢失时，每一次唤醒都会走到 ensureSession 的 create 分支。
   * 若不加节流、而 DSH 侧又刚好在抖动（create 失败 / 会话随即 not-found），
   * 就会在几十秒内连续开出好几个会话——那才是「任务堆积」的真正来源。
   * 30 秒的依据：唤醒批次窗口是 20 秒，一个批次内最多尝试一次。
   * 记的是**尝试**时间而非成功时间：创建失败也必须计入，否则失败路径会失去节流。
   */
  // 注意用「是不是给了数」判断，而不是 `x || 30000` —— 那样配 0（想关掉节流）会被
  // falsy 吃掉、反而变成默认的 30 秒（同类坑见 20261030-config-silent-ignore）。
  const rawCreateThrottle = Number(scope.cfg.socialV2?.wake?.sessionCreateThrottleMs);
  scope.SESSION_CREATE_THROTTLE_MS = Number.isFinite(rawCreateThrottle) && rawCreateThrottle >= 0
    ? Math.round(rawCreateThrottle)
    : 30000;
  scope.sessionCreateAttemptAt = scope.APP_STATE.session.sessionCreateAttemptAt;
  scope.promptQueues = scope.APP_STATE.session.promptQueues;

  // ── Token 用量账本（控制台「令牌与花费」） ───────────────────────────────
  // 权威总量取 DSH 的 tokenUsage 投影（整条会话日志累计，含桥接启动前的历史），
  // 逐轮明细由 assistant/message 的 usage 折叠而来；花费在读取时按价目表折算。
  scope.priceTable = resolvePriceTable(scope.cfg.pricing);
  scope.tokenLedger = scope.APP_STATE.model.tokenLedger = createTokenLedger({
    file: scope.TOKEN_USAGE_FILE,
    log: (...args) => log(...args),
    priceTable: scope.priceTable,
    // 会话 → QQ 会话归属：学习会话单独记账，其余未知会话归入「未归属」。
    resolveKey: (sessionId) => scope.reverse.get(sessionId)
      ?? (scope.learnerSessions.has(sessionId) || (scope.slangLearnerSessionId && sessionId === scope.slangLearnerSessionId)
        ? 'internal:黑话学习'
        : undefined)
  });

  // 2026-12-05 P2：档位质量分（黄金集产出）。文件缺失时 qualityOf 返回 null，
  // decideSmartSwitch 的软因子自动失效 → 行为与加质量分之前完全一致。
  scope.tierQuality = scope.APP_STATE.model.tierQuality = createTierQuality({ file: scope.TIER_QUALITY_FILE, log: (...a) => log(...a) });

  /** sessionId -> 最近一次已知的实际模型。切换模型会让单价差好几倍，所以按会话记。 */
  scope.sessionModels = scope.APP_STATE.session.sessionModels;
  const nominalModel = () => scope.cfg.dsh?.model || 'deepseek-flash';

  /**
   * 群聊日预算读取器。
   *
   * 为什么要单独一层而不是直接读账本：群聊的成本大头是**被唤醒的次数**（每轮唤醒都是一次
   * 全量上下文计费），而一次爆发式发言可能连续问很多次"现在什么档位"。reader 内部带 30 秒
   * 缓存，避免每问一次就扫一遍用量账本。
   *
   * 只作用于 `group:` 会话 —— 私聊是操作者自己找 AI 说话，不该被群聊额度牵连。
   */
  const groupBudgetReader = scope.APP_STATE.model.groupBudgetReader = createGroupBudgetReader({
    file: scope.TOKEN_USAGE_FILE,
    model: nominalModel(),
    table: scope.priceTable
  });

  /**
   * 饭盆配置与账本（讨饭 / 投喂）。
   *
   * 语义见 food-bank.js 文件头：机器人**无法真正领取** QQ 红包（SnowLuma 只给一句纯文本，
   * SDK 也没有红包接口），所以「收到红包」落地为「记一次投喂」，按固定饭量补当日额度。
   * 这是有意的产品设定，不是技术妥协的伪装——提示词里明确禁止它声称抢到了多少钱。
   */
  scope.FOOD_CFG = resolveFoodConfig(scope.cfg.socialV2?.food ?? {});
  // 转发对象默认就是老大本人：`food.ownerQQ` 留空时跟随顶层 `ownerQQ`，不用两处各配一遍。
  // 名字（默认「老大」）单独可配，方便将来换称呼；真实生效的是这句话的口径，不是名字。
  if (!scope.FOOD_CFG.ownerQQ && scope.cfg.ownerQQ) {
    scope.FOOD_CFG.ownerQQ = String(scope.cfg.ownerQQ).replace(/\D/g, '');
  }
  /** 统一取「收不了红包 → 转给谁」这组参数，避免各处漏传导致文案自相矛盾。 */
  function foodForwardArgs() {
    return {
      ownerName: scope.FOOD_CFG.ownerName,
      ownerQQ: scope.FOOD_CFG.ownerQQ,
      forwardRedPacket: scope.FOOD_CFG.forwardRedPacket
    };
  }
  scope.foodForwardArgs = foodForwardArgs;
  const FOOD_LEDGER_FILE = path.isAbsolute(scope.FOOD_CFG.ledgerFile)
    ? scope.FOOD_CFG.ledgerFile
    : path.join(scope.ROOT, scope.FOOD_CFG.ledgerFile);
  /** 投喂账本带 30s 缓存：一轮回合里会多次问"今天补了多少饭"，每次都全量扫文件没必要。 */
  let feedCacheAt = 0;
  let feedCache = null;
  // 函数体已搬到 src/bridge-today-feed.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let todayFeedImpl = null;
  function todayFeed(...args) {
    if (!todayFeedImpl) todayFeedImpl = createTodayFeed({ readTodayFeed: readTodayFeed, sumFeedYuan: sumFeedYuan, FOOD_CFG: scope.FOOD_CFG, FOOD_LEDGER_FILE, getFeedCache: () => feedCache, setFeedCache: (v) => { feedCache = v; }, getFeedCacheAt: () => feedCacheAt, setFeedCacheAt: (v) => { feedCacheAt = v; }});
    return todayFeedImpl(...args);
  }
  scope.todayFeed = todayFeed;
  function invalidateFeedCache() {
    feedCacheAt = 0;
    feedCache = null;
  }
  /** 记一笔投喂（红包 / 手动命令 / 讨饭记录共用这个账本，用 source 区分）。 */
  function recordFeed({ yuan, by, source, note }) {
    const entry = appendFeedEntry({ file: FOOD_LEDGER_FILE, yuan, by, source, note });
    invalidateFeedCache();
    return entry;
  }
  scope.recordFeed = recordFeed;

  // 余额熔断读取器（30 秒 TTL）：只看 DSH 账本的真实余额，不看日预算。
  // 配置挂在 socialV2.balanceGuard 下；没配置 = 未启用，行为与老版本完全一致。
  scope.balanceGuardReader = scope.APP_STATE.model.balanceGuardReader = createBalanceGuardReader({
    file: scope.cfg.socialV2?.balanceGuard?.stateFile || undefined,
    useVoucher: scope.cfg.socialV2?.balanceGuard?.useVoucher !== false,
    useOfficial: scope.cfg.socialV2?.balanceGuard?.useOfficial !== false
  });

  /** 当前群聊预算档位；未启用/非群聊/异常时返回 null（调用方一律按"放行"处理）。 */
  // 函数体已搬到 src/bridge-group-budget-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let groupBudgetOfImpl = null;
  function groupBudgetOf(...args) {
    if (!groupBudgetOfImpl) groupBudgetOfImpl = createGroupBudgetOf({ resolveStopThreshold: resolveStopThreshold, shouldStopForBalance: shouldStopForBalance, log: log, todayFeed: scope.todayFeed, cfg: scope.cfg, groupBudgetReader, nominalModel, balanceGuardReader: scope.balanceGuardReader });
    return groupBudgetOfImpl(...args);
  }
  scope.groupBudgetOf = groupBudgetOf;

  /**
   * 发送侧闸门：额度耗尽时返回要给模型看的拒绝文案，否则 null。
   *
   * 为什么唤醒已经拦了还要拦发送：一回合内也可能花超（比如这轮触发了联网搜索 + 多步工具），
   * 而那个回合仍在进行中，唤醒了就必然有机会说话。文案写成"明天零点恢复 + 现在安静看着"，
   * 是为了让模型知道这是规则而不是故障，不要反复重试发送。
   */
  // 函数体已搬到 src/bridge-group-budget-send-error.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.groupBudgetSendErrorImpl = null;
  // groupBudgetSendError 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 打开（或复用）一张讨饭许可。
   *
   * 讨饭许可 = 「额度耗尽时唯一能放行一条群发言」的临时通行证。三件事必须一起做对：
   *   1. 只在**真的没钱**时才发（planBeg 判档位/冷却/次数），否则会变成日常卖惨；
   *   2. 打开后必须真的说出话才算讨过（计数在 recordSentMessagesV2 里落，不在这里）；
   *   3. 幂等：同一张许可没被用掉就复用，避免一次讨饭被后面的重试链路重复开票。
   *
   * 为什么普通发送闸门要认这张证：讨饭的语义是"没钱所以开口"，若 stop 档一律哑掉，
   * 这机制就自相矛盾——永远讨不到饭。这是刻意的例外，且有冷却与次数双重上限。
   */
  // 函数体已搬到 src/bridge-try-open-beg-license.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let tryOpenBegLicenseImpl = null;
  function tryOpenBegLicense(...args) {
    if (!tryOpenBegLicenseImpl) tryOpenBegLicenseImpl = createTryOpenBegLicense({ countBegsToday: countBegsToday, planBeg: planBeg, begLicenseActive: begLicenseActive, saveSocialV2State: scope.saveSocialV2State, FOOD_CFG: scope.FOOD_CFG });
    return tryOpenBegLicenseImpl(...args);
  }
  scope.tryOpenBegLicense = tryOpenBegLicense;

  /**
   * 道谢许可：红包来了但额度已尽时，放行一句「谢谢 + 请转给我老大」。
   *
   * 为什么必须有这张证（而不是让 feed 唤醒直接绕闸门）：
   * 群额度见底的那天正好最可能有人发红包（她在讨饭），唤醒放行了、可发送闸门还写着
   * 「这条发不出去」——她只能干看着，道谢一个字的成本反而省不出来。红包 = 有人真掏钱，
   * 不回一句在人情上是最伤的。所以给它一张**独立的、不复用讨饭计数**的一次性通行证：
   * 用 begLicense 会把"道谢"记成"讨了一次饭"，吃掉两小时讨饭冷却，方向正好相反。
   */
  function openFeedLicense(st, now = Date.now()) {
    if (!st) return false;
    if (begLicenseActive({ license: st.feedLicense, now })) return true;
    st.feedLicense = { at: now, used: 0, ttlMs: scope.FOOD_CFG.feedLicenseTtlMs };
    scope.saveSocialV2State();
    return true;
  }
  scope.openFeedLicense = openFeedLicense;

  /** 讨饭冷却剩余（给提示词与日志用）。 */
  // 函数体已搬到 src/bridge-beg-cooldown-remain-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let begCooldownRemainOfImpl = null;
  function begCooldownRemainOf(...args) {
    if (!begCooldownRemainOfImpl) begCooldownRemainOfImpl = createBegCooldownRemainOf({ begCooldownRemain: begCooldownRemain, FOOD_CFG: scope.FOOD_CFG });
    return begCooldownRemainOfImpl(...args);
  }
  scope.begCooldownRemainOf = begCooldownRemainOf;

  /**
   * 讨饭提示段落。只在「额度见底 + 冷却已过 + 今天还没讨够」时非空。
   *
   * 刻意做成**条件注入**而不是固定段：这段有 200 多字，每轮都发等于白烧 token；
   * 而绝大多数回合是不缺钱的，所以平时必须一个字都不占。
   */
  // 函数体已搬到 src/bridge-build-beg-hint-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildBegHintLineImpl = null;
  function buildBegHintLine(...args) {
    if (!buildBegHintLineImpl) buildBegHintLineImpl = createBuildBegHintLine({ countBegsToday: countBegsToday, buildBegLine: buildBegLine, buildPrivateBegHintLine, begCooldownRemainOf: scope.begCooldownRemainOf, foodForwardArgs: scope.foodForwardArgs, FOOD_CFG: scope.FOOD_CFG });
    return buildBegHintLineImpl(...args);
  }
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function buildPrivateBegHintLine(...args) {
    if (!buildPrivateBegHintLineImpl) buildPrivateBegHintLineImpl = createBuildPrivateBegHintLine({ countBegsToday: countBegsToday, recentMentionsFoodOrMoney: recentMentionsFoodOrMoney, log: log, describeCooldown: describeCooldown, buildPrivateBegLine: buildPrivateBegLine, begCooldownRemainOf: scope.begCooldownRemainOf, isBalanceStopped, saveSocialV2State: scope.saveSocialV2State, foodForwardArgs: scope.foodForwardArgs, FOOD_CFG: scope.FOOD_CFG });
    return buildPrivateBegHintLineImpl(...args);
  }
function isBalanceStopped(...args) {
    if (!isBalanceStoppedImpl) isBalanceStoppedImpl = createIsBalanceStopped({ resolveStopThreshold: resolveStopThreshold, shouldStopForBalance: shouldStopForBalance, cfg: scope.cfg, balanceGuardReader: scope.balanceGuardReader });
    return isBalanceStoppedImpl(...args);
  }
  // 上提：这些名字原来在切块里声明，块外还要用，改由阶段函数回填
  let buildPrivateBegHintLineImpl;
  let isBalanceStoppedImpl;
  // 活视图：给 bridge-stage-07b.js 用的 main 作用域
  let runStage07bView = null;
  const getRunStage07bView = () => {
    if (!runStage07bView) {
      runStage07bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
    buildBegHintLine, buildPrivateBegHintLine,
    get buildPrivateBegHintLineImpl() { return buildPrivateBegHintLineImpl; }, set buildPrivateBegHintLineImpl(v) { buildPrivateBegHintLineImpl = v; },
    isBalanceStopped, get isBalanceStoppedImpl() { return isBalanceStoppedImpl; }, set isBalanceStoppedImpl(v) { isBalanceStoppedImpl = v; },
    nominalModel, pendingWakeLeaseTimers,
      }));
    }
    return runStage07bView;
  };
  if (await stageNS07b.runStage07b({ scope: getRunStage07bView() })) return;
async function deliverPromptNow(...args) {
    if (!scope.createDeliverPromptNowImpl) scope.createDeliverPromptNowImpl = createDeliverPromptNow({ closingTools: scope.closingTools, QUEUE_MAX: scope.QUEUE_MAX, STATE_DIR: scope.STATE_DIR, api: scope.api, auditAndSend: scope.auditAndSend, buildLearnedContextBlock: buildLearnedContextBlock, buildOwnerMemoryInjection: scope.buildOwnerMemoryInjection, buildTimeSenseLine: scope.buildTimeSenseLine, buildWakePromptV2: scope.buildWakePromptV2, buildWakeSnapshotV2: scope.buildWakeSnapshotV2, canonicalV2Key: scope.canonicalV2Key, cfg: scope.cfg, compactRepeatBlocks: scope.compactRepeatBlocks, disarmPendingWakeLease: scope.disarmPendingWakeLease, dropPendingWakeKey: scope.dropPendingWakeKey, enqueueForRetry: scope.enqueueForRetry, ensureChatModel: scope.ensureChatModel, ensureSession: scope.ensureSession, ensureTurnModel: scope.ensureTurnModel, getSocialV2State: scope.getSocialV2State, handleDeliveryFailure: scope.handleDeliveryFailure, isCurrentSession: scope.isCurrentSession, isOwnerPrivateKey: scope.isOwnerPrivateKey, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, log: log, logSessionPickShadow: scope.logSessionPickShadow, mdToPlain: mdToPlain, noteModelMessagesV2: noteModelMessagesV2, planPerceptionInjection: planPerceptionInjection, queued: queued, recordChainRequest: scope.recordChainRequest, resolveMediaList: scope.resolveMediaList, resolveSessionModel: scope.resolveSessionModel, saveSocialV2State: scope.saveSocialV2State, shieldInboundPrompt: scope.shieldInboundPrompt, social: scope.social, socialV2: scope.socialV2, turnDeliveredSeqs: scope.turnDeliveredSeqs, visionBorrowed: visionBorrowed, withSlangContext: scope.withSlangContext, getCurrentMode: () => scope.currentMode, getDshReady: () => scope.dshReady, getLastWakeBlocks: () => scope.lastWakeBlocks });
    return scope.createDeliverPromptNowImpl(...args);
  }
  scope.deliverPromptNow = deliverPromptNow;

  return false;
}
