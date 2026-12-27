import * as stageNS01b from './bridge-stage-01b.js';
import { TIMER_WAKE_REASONS } from './bridge-state.js';
import { createIsQuoteTargetSelf } from './bridge-is-quote-target-self.js';
import { createAppendSocialV2Poke } from './bridge-append-social-v2-poke.js';
import { log, createCappedLogger } from './bridge-log.js';
import { createNormalizeHistoryMessage } from './bridge-history-normalize.js';
import { stickerLabel } from './message-segments.js';
import { truncateText, truncateTextTail } from './md-to-plain.js';
import { HISTORY_MESSAGE_FLAG } from './history-catchup.js';
import { createRecordToolCallAxis } from './bridge-record-tool-call-axis.js';
import { createAppendToolLog } from './bridge-append-tool-log.js';
import { createRedactSensitive } from './bridge-redact-sensitive.js';
import { createSanitizeToolArgs } from './bridge-sanitize-tool-args.js';
import { createRepeatWake } from './bridge-repeat-wake.js';
import { createDecideWakeV2 } from './bridge-decide-wake-v2.js';
import { decideWake, SCENES as WAKE_SCENES, formatScoreLine } from './wake/wake-score.js';
import { createRecordWakeScoreShadow } from './bridge-record-wake-score-shadow.js';
import { default as path } from 'node:path';
import { default as fs } from 'node:fs';
import { createMemoryFlow } from './bridge-memory-flow.js';
import { createMarkStableInjectDirty } from './bridge-mark-stable-inject-dirty.js';
import { createFreshAngle } from './bridge-fresh-angle.js';
import { nearDuplicateScore, sameBeatScene } from './repeat-guard.js';
import { repeatedImageView } from './viewed-image-memory-lib.js';
import { pickLifeSeed, pickFreshAngle } from './topic-freshness.js';
import { loadLife } from './life/life-line-lib.js';
import { createBuildWakeReminderPromptV2 } from './bridge-build-wake-reminder-prompt-v2.js';
import { TOOL_REAL_NAME_LINE } from './prompt-templates.js';
import { createWakeDelivery } from './bridge-wake-delivery.js';
import { describeProcessTarget } from './bridge-pure-utils-misc.js';
import { createHandleProcessVerdict } from './bridge-process-verdict.js';
import { execFileSync } from 'node:child_process';
import { createIssueToolToken } from './bridge-issue-tool-token.js';
import { createMaybeScheduleMorningRitual } from './bridge-maybe-schedule-morning-ritual.js';
// 阶段函数：runStage01（原 D:/qq-bridge-split/src/bridge.js L11746~L13245，共 1500 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage01(scope) {
  // 在本地 recentMessages 里按真实 messageId 找被引用消息（2026-12-08）。
  // 只认同一个会话、且 messageId 完全一致的条目；找不到就返回 null，交给网关。
  // 函数体已搬到 src/bridge-find-local-reply-info.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.findLocalReplyInfoImpl = null;
  // findLocalReplyInfo 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-reply-info.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveReplyInfoImpl = null;
  // resolveReplyInfo 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 发送引用时解析目标：支持真实 QQ message_id，也支持 recentMessages 里的 seq（自动映射到真实 messageId）。
  // 函数体已搬到 src/bridge-resolve-reply-target-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveReplyTargetV2Impl = null;
  // resolveReplyTargetV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 判断当前消息是否“引用/回复了机器人自己”：若是，则桥接层也把它当作直接对 AI 说。
  // 函数体已搬到 src/bridge-is-quote-target-self.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let isQuoteTargetSelfImpl = null;
  async function isQuoteTargetSelf(...args) {
    if (!isQuoteTargetSelfImpl) isQuoteTargetSelfImpl = createIsQuoteTargetSelf({ resolveReplyInfo: scope.resolveReplyInfo });
    return isQuoteTargetSelfImpl(...args);
  }

  // ── 二代仿真模式（reserved2）唤醒调度 ──────────────────────────────────
  // C8 自发时段：回填「产物后来有没有被用上」的节流。每条消息都读一遍账本没必要，1 分钟一次够。
  scope.lastMarkUsedAt = 0;

    function appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = []) {
    return scope.getSocialMediaDomain().appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media, userId, forwardIds);
  }
  // 白盒测试面：原先只活在 main() 作用域，拆分后 harness 从 S 上取不到（test-audit-regressions R16 报
  // `h.appendSocialV2Message is not a function`）。挂到 S 上，生产侧等价、无副作用。
  scope.appendSocialV2Message = appendSocialV2Message;

  // 二代拍一拍事件写入最近/未读消息流，让 AI 能看到“谁拍了拍谁/拍了拍我”。
  // 函数体已搬到 src/bridge-append-social-v2-poke.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let appendSocialV2PokeImpl = null;
  function appendSocialV2Poke(...args) {
    if (!appendSocialV2PokeImpl) appendSocialV2PokeImpl = createAppendSocialV2Poke({ log: log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, cfg: scope.cfg });
    return appendSocialV2PokeImpl(...args);
  }

  // ── 上线补历史（socialV2.history） ───────────────────────────────────────
  //
  // 解决的问题：桥接/QQ 掉线期间 SnowLuma 不会补发消息，这些消息只存在于 QQ 历史记录里。
  // 不补的后果是模型「失忆」——重启后不知道断线时群里说了什么，接着上一句继续聊就会答非所问。
  //
  // 三个刻意的取舍：
  //   1. **只并入未读，不主动发起发言。** 补回来的消息进 st.unread，等下一次正常唤醒时
  //      一起看到；如果在这里直接触发发言，会出现「上线第一句就在回几小时前的旧话题」。
  //   2. **失败一律静默降级。** 老版本 SnowLuma 没有 get_group_msg_history，报错不能影响
  //      正常连接流程——补历史是加分项，不是启动前置条件。
  //   3. **60 秒节流 + 单实例锁。** QQ 重连风暴时 bot_status 会连续 online 好几次，
  //      没有这两道闸会把历史接口打成请求洪流。
  let historyCatchupRunning = false;
  let historyCatchupLastAt = 0;
  // 补历史是否已在本进程内做过一次：心跳会抢先置 accountOnline，边沿判定不可靠。
  scope.historyCatchupBootDone = false;

  /**
   * 把 OneBot 的历史消息归一化成内部消息结构。
   *
   * 关键坑：OneBot 的 time 是**秒**，内部一律用毫秒。差 1000 倍会让所有消息被
   * selectMissedHistory 判成 1970 年的旧消息而被整批丢弃（静默全丢，最难查）。
   */
  // 函数体已搬到 src/bridge-history-normalize.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let normalizeHistoryMessageImpl = null;
  function normalizeHistoryMessage(...args) {
    if (!normalizeHistoryMessageImpl) normalizeHistoryMessageImpl = createNormalizeHistoryMessage({ stickerLabel: stickerLabel, truncateText: truncateText, truncateTextTail: truncateTextTail, HISTORY_MESSAGE_FLAG: HISTORY_MESSAGE_FLAG, aiSent: scope.aiSent, selfUserId: () => scope.selfUserId, cfg: scope.cfg });
    return normalizeHistoryMessageImpl(...args);
  }

  /**
   * 补回历史时顺手修本地账（2026-12-08）。
   * 老的「文字 + 表情」通道把文字发出去了却只记了文本、没记 messageId；QQ 历史里同一条
   * 是有 id 的。按「同文本 + 时间差 ≤12 秒」认领 id 后，引用解析就能走本地账，
   * 不必去问可能串号的网关（01:09 现场就是这么答错的）。
   * @returns {number} 修好的条数
   */


  /**
   * 上线/重连时补回断线期间的消息。
   * @returns {Promise<{ok:boolean, added?:number, skipped?:string}>}
   */


  // 函数体已搬到 src/bridge-sent-record.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordSentMessagesV2Impl = null;
  // recordSentMessagesV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // readFeedbackEntries 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-append-feedback-entry.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.appendFeedbackEntryImpl = null;
  // appendFeedbackEntry 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数



  const appendToolLogFile = createCappedLogger(scope.TOOL_LOG_FILE, 2000);

  /**
   * 记录一次 tool/call 的轮次坐标，返回 {turn, step}（2026-11-12）。
   * 与 toolCallAxis 配合：call 行写入后，result 行靠 callId 对回同一步，
   * 这样一条流水就能回答「第几轮第几步、调了什么、成没成」。
   */
  // 函数体已搬到 src/bridge-record-tool-call-axis.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordToolCallAxisImpl = null;
  function recordToolCallAxis(...args) {
    if (!recordToolCallAxisImpl) recordToolCallAxisImpl = createRecordToolCallAxis({ toolTurnSeq: scope.toolTurnSeq, toolTurnStep: scope.toolTurnStep, toolCallAxis: scope.toolCallAxis });
    return recordToolCallAxisImpl(...args);
  }

  // 函数体已搬到 src/bridge-append-tool-log.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let appendToolLogImpl = null;
  function appendToolLog(...args) {
    if (!appendToolLogImpl) appendToolLogImpl = createAppendToolLog({ log: log, redactSensitive, appendToolLogFile, qzoneLastPostCache: scope.qzoneLastPostCache , redactSensitiveText: scope.redactSensitiveText, atomicWriteJson: scope.atomicWriteJson, QZONE_FILE: scope.QZONE_FILE, setQzoneLastPostCache: (v) => { scope.qzoneLastPostCache = v; } });
    return appendToolLogImpl(...args);
  }

  const SENSITIVE_ARG_KEYS = new Set(['token', 'authorization', 'password', 'passwd', 'secret', 'apikey', 'api_key', 'accesskey', 'access_key', 'accesstoken', 'access_token', 'cookie', 'session', 'privatekey', 'private_key', 'clientsecret', 'client_secret', 'refreshtoken', 'refresh_token', 'x-agent-token', 'x_agent_token']);
  // 函数体已搬到 src/bridge-redact-sensitive.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let redactSensitiveImpl = null;
  function redactSensitive(...args) {
    if (!redactSensitiveImpl) redactSensitiveImpl = createRedactSensitive({ SENSITIVE_ARG_KEYS , redactSensitiveText: scope.redactSensitiveText});
    return redactSensitiveImpl(...args);
  }

  // 函数体已搬到 src/bridge-sanitize-tool-args.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sanitizeToolArgsImpl = null;
  function sanitizeToolArgs(...args) {
    if (!sanitizeToolArgsImpl) sanitizeToolArgsImpl = createSanitizeToolArgs({ truncateText: truncateText, redactSensitive });
    return sanitizeToolArgsImpl(...args);
  }


  const __stageDestruct1 = createRepeatWake({
    cfg: scope.cfg,
    REPEAT_BLOCK_PATTERNS: scope.REPEAT_BLOCK_PATTERNS,
    REPEAT_TAIL_PATTERNS: scope.REPEAT_TAIL_PATTERNS,
    readRoleInjectLedger: scope.readRoleInjectLedger,
    ROLE_FULL_REFRESH_ROUNDS_DEFAULT: scope.ROLE_FULL_REFRESH_ROUNDS_DEFAULT,
    saveRoleInjectLedger: scope.saveRoleInjectLedger,
    refreshGroupMuteV2: scope.refreshGroupMuteV2,
    groupBudgetOf: scope.groupBudgetOf,
    decideWakeV2,
    fatigueTierV2: scope.fatigueTierV2,
    peopleEmotion: scope.peopleEmotion,
    selfNickname: scope.selfNickname,
    getState: () => scope.state,
    setState: (v) => { scope.state = v; },
  }); const { evaluateWakeTriggerV2 } = __stageDestruct1; ({ compactRepeatBlocks: scope.compactRepeatBlocks } = __stageDestruct1);

  /**
   * v2 唤醒判定的评分入口（2026-11-20）。
   *
   * **为什么必须有这一层**：一代 `social` 路径的三处随机只在 `currentMode === 'reserved'` 时才执行
   * （见 isSocialEnabled），而线上长期跑的是 `reserved2`。所以评分只改那边等于没改——
   * 这是本项目最经典的「改了没生效」，差点又踩一次。
   *
   * 惩罚项刻意复用 `silentWakeStreak`（连续几次醒来没开口）而不是新加"主动开口没人接"字段：
   * 语义上它更准——醒了却没话可说，本身就证明那次唤醒不该发生，正是评分要压的东西。
   */
  // 函数体已搬到 src/bridge-decide-wake-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let decideWakeV2Impl = null;
  function decideWakeV2(...args) {
    if (!decideWakeV2Impl) decideWakeV2Impl = createDecideWakeV2({ decideWake: decideWake, WAKE_SCENES: WAKE_SCENES, log: log, formatScoreLine: formatScoreLine, wakeScoreConfig: scope.wakeScoreConfig, pendingTopicsFor: scope.pendingTopicsFor, recordWakeScoreShadow, cfg: scope.cfg });
    return decideWakeV2Impl(...args);
  }

  /**
   * 影子模式的校准数据（2026-11-20）。
   *
   * 为什么要独立文件：shadow 的价值全在"如果按评分会怎样"，但一条消息一条日志会把
   * bridge.log 刷满、也会淹掉真正的告警。进 `state/wake-score-shadow.jsonl`，
   * 一天后拿它算触发率与实际分布，再决定阈值和要不要切 gate。
   * 超过 8MB 自动滚一份旧的（只留一代，够回溯了）。
   */
  // 函数体已搬到 src/bridge-record-wake-score-shadow.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let recordWakeScoreShadowImpl = null;
  function recordWakeScoreShadow(...args) {
    if (!recordWakeScoreShadowImpl) recordWakeScoreShadowImpl = createRecordWakeScoreShadow({ path: path, fs: fs, wakeScoreConfig: scope.wakeScoreConfig , STATE_DIR: scope.STATE_DIR});
    return recordWakeScoreShadowImpl(...args);
  }









  // 函数体已搬到 src/bridge-rollback-read-state-if-no-reply-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.rollbackReadStateIfNoReplyV2Impl = null;
  // rollbackReadStateIfNoReplyV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /** 本地 HH:MM（与消息 at 字段同一口径）。 */


  // 函数体已搬到 src/bridge-time-sense-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.timeSenseCfgImpl = null;
  // timeSenseCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 最近一条红包是谁发的（给「饭来了」回合点名用）。
   *
   * 为什么不把发送者塞进唤醒原因字符串：reason 参与优先级比较与日志，塞人会造成
   * 「同一原因不同字符串」的升级误判。红包消息本身已入 recent/unread，直接反查最稳。
   */


  /**
   * 【时间感】规则块。没有可判断的消息时返回空串（引导/定时唤醒不必背这段）。
   *
   * 注意阈值必须和 §timeSenseCfg 一致，否则模型会看到自相矛盾的两档。
   */
  // 函数体已搬到 src/bridge-build-time-sense-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildTimeSenseLineImpl = null;
  // buildTimeSenseLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 常驻规则是否已生效（2026-11-17）────────────────────────────────────
  // 两个条件同时满足才省掉每轮全文：
  //   ① 预设产物里真的有 RESIDENT_RULES_MARKER；
  //   ② 这个本子是在该产物之后才建的（presetBootAt >= 产物 mtime）——
  //      DSH 的 preset 是「建会话时读的」，老本子的 system prompt 还是旧预设，
  //      对它省掉每轮全文等于把硬规则丢了。
  // socialV2.wake.residentRules === false 可强制关掉（回滚用）。
  scope.residentRulesProbe = { at: 0, value: false, mtime: 0 };
  // 函数体已搬到 src/bridge-resident-rules-active.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.residentRulesActiveImpl = null;
  // residentRulesActive 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── owner 私聊记忆注入：增量模式（2026-11-17）────────────────────────────
  // 现场实测：最近 30 次唤醒平均 prompt 11,908 字，其中跨唤醒逐字重复的静态内容
  // 约 9,096 字（76%）。重复的大头之一是 owner 私聊的【记忆·三层】——
  // 最近窗口 12 条原文 + 滚动摘要 + 关系摘要，每轮原样重发一遍。
  // 这些内容上一轮已经在上下文里了，再发一次只是让她重读，白付 token 还加速压缩。
  //
  // 现在的口径（socialV2.memoryTiers.incremental，默认开）：
  //   · bootstrap（换本子/重连）→ 全量一次；
  //   · 期间发生过上下文压缩（markStableInjectDirty 打 dirty）→ 全量一次；
  //   · 距上次全量满 fullRefreshRounds 轮 → 全量一次兜底；
  //   · 其余轮次 → 只发新增窗口条目 + 有变化的摘要/关系摘要；都没变化时一个字都不发。
  // 关掉（false）就退回旧行为：每轮全量。回滚只改配置，不用改代码。
  const MEMORY_SEEN_MAX = 240;

  ({ buildOwnerMemoryInjection: scope.buildOwnerMemoryInjection, catchUpLostHistory: scope.catchUpLostHistory } = createMemoryFlow({
    worldMemoryLimit: scope.worldMemoryLimit,
    getSocialV2State: scope.getSocialV2State,
    saveSocialV2State: scope.saveSocialV2State,
    cfg: scope.cfg,
    MEMORY_SEEN_MAX,
    onebotHttpAction: scope.onebotHttpAction,
    normalizeHistoryMessage,
    EPISODE_DIR: scope.EPISODE_DIR,
    // 2026-12-27：延迟包装——本阶段装配时 scope.updateEmotionForMessage 还没定义（它在 stage-16）。
    // 补回的历史消息要能和正常入站一样落情绪账，否则退避判据会以为「很久没人理我」。
    updateEmotionForMessage: (...a) => scope.updateEmotionForMessage(...a),
    getState: () => scope.state,
    getHistoryCatchupRunning: () => historyCatchupRunning,
    getHistoryCatchupLastAt: () => historyCatchupLastAt,
    setState: (v) => { scope.state = v; },
    setHistoryCatchupRunning: (v) => { historyCatchupRunning = v; },
    setHistoryCatchupLastAt: (v) => { historyCatchupLastAt = v; },
  }));

    // buildWakeSnapshotV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-reply-timing-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.replyTimingV2Impl = null;
  // replyTimingV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 机器人自己的身份（昵称 + QQ 号）。**必须显式写进 prompt**：
  // agent 能看到的消息里只有 "@樰" 这串文本，没人告诉它"樰"就是它自己，于是它会把
  // @自己 当成 @别人、已读不回（issue #29）。群名片可能与昵称不同，但 at/引用段里
  // 带的是 QQ 号，所以两条都给。
  // 函数体已搬到 src/bridge-self-identity-text-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.selfIdentityTextV2Impl = null;
  // selfIdentityTextV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 【会话 key】+【会话令牌】这两行，唤醒提示词和收尾提醒提示词共用。
   *
   * 2026-11-12 事故：提示词里只给了令牌、没给 key —— key 只以 `【唤醒】group:<group-id>`
   * 的形式顺带出现，模型得自己从里面抠。弱档模型（glm-4.x-flash）抠不出来，直接抄了
   * 工具 schema 里的格式样例 `group:群号`，于是每次发送都被判「agent token 无效」，
   * 它据此认定令牌过期，连开 6 步换令牌换工具，最后放弃发言，正文只剩一句
   * 「我收到群友的消息了，现在回复一下：」——占了保底转发的出站名额。
   * 令牌那行早就明写「原样填进 token 参数」，key 这行照同一个写法补上，歧义就没了。
   */
  // 函数体已搬到 src/bridge-session-key-token-lines-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sessionKeyTokenLinesV2Impl = null;
  // sessionKeyTokenLinesV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 恒定段去重（2026-11-13）──────────────────────────────────────────
  // 为什么要有这个：每轮唤醒提示里有一批「内容几乎不变」的段
  //   记忆·三层 1.9K 字 + 最近的我 1.1K 字 + 长期记忆库 0.6K 字 ≈ 3.7K 字/轮。
  // 实测同一条会话 20 轮唤醒里，这三段逐字节相同，等于白付 7.4 万字、
  // 把上下文一路顶到压缩阈值；压掉之后下一轮又原样送回来，压缩全程在做无用功。
  //
  // 为什么只能在桥接侧做：DSH 的 sessions.prompt 只有 append 语义（参数是
  // {sessionId, mode, content}，没有 surfaceOp），"替换上一条"在 API 层不存在。
  // 所以改成内容寻址：hash 与上一条完全一致时只发一行占位，让模型沿用上文那份。
  //
  // 失效条件（任一命中就必须全量重发，宁可多付一次也不能让她真的"忘了"）：
  //   ① 内容 hash 变了（记忆/人格真的更新）—— 自然失效；
  //   ② 期间发生过上下文压缩 —— 上文那份可能已被折进摘要（见 markStableInjectDirty）；
  //   ③ 距上次全量已超过 STABLE_MAX_ROUNDS 轮 —— 兜底定期刷新。
  scope.STABLE_MAX_ROUNDS = 6;
  scope.STABLE_STALE_NOTICE = '【记忆与人格·未变化】前面几轮已经给过你同一份「最近的我 / 记忆·三层 / 长期记忆库」，事实内容一个字都没变（只有「几分钟前」这类相对时间标注会随钟表自己往后走，忽略即可），直接沿用上文那份——不要因为这里没重复就当成忘了，也不要重读一遍。\n\n';


  // 函数体已搬到 src/bridge-mark-stable-inject-dirty.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let markStableInjectDirtyImpl = null;
  function markStableInjectDirty(...args) {
    if (!markStableInjectDirtyImpl) markStableInjectDirtyImpl = createMarkStableInjectDirty({ log: log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State });
    return markStableInjectDirtyImpl(...args);
  }

  /**
   * 判定本轮能否省掉恒定段。
   * @returns {{skip:boolean, round:number}} skip=true 表示这三段与上一条注入逐字节相同。
   */
  // 函数体已搬到 src/bridge-plan-stable-dedup.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.planStableDedupImpl = null;
  // planStableDedup 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // C 期观察类任务的节流时间戳（习惯沉淀 + 行为漂移）。放函数外，跨轮保持。
  scope.lastSelfSweepAt = 0;
  // 2026-12-08 P0c：最近一次唤醒 prompt 的分块字数（只观测，不改行为）。
  // 调注入要先知道「谁在吃字数」，否则只能凭感觉砍。
  scope.lastWakeBlocks = null;

  // 2026-12-11：改成 async —— 语义召回要发一次 embedding 请求；调用点两处都在 async 函数里。
  // 函数体已搬到 src/bridge-wake-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildWakePromptV2Impl = null;
  // buildWakePromptV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 复读换角度提示（第 63 刀搬出）：工厂在这里建一次，调用时传当次的 key / st。
  // st 是 buildWakePromptV2 内按 key 现取的会话快照，不能提前注入 —— 每个会话不同。
  scope.freshAngle = createFreshAngle({
    cfg: scope.cfg, nearDuplicateScore: nearDuplicateScore, sameBeatScene: sameBeatScene, repeatedImageView: repeatedImageView,
    log: log, pickLifeSeed: pickLifeSeed, STATE_DIR: scope.STATE_DIR, loadLife: loadLife, pickFreshAngle: pickFreshAngle, path: path
  });

  // 函数体已搬到 src/bridge-build-wake-reminder-prompt-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildWakeReminderPromptV2Impl = null;
  function buildWakeReminderPromptV2(...args) {
    if (!buildWakeReminderPromptV2Impl) buildWakeReminderPromptV2Impl = createBuildWakeReminderPromptV2({ TOOL_REAL_NAME_LINE: TOOL_REAL_NAME_LINE, selfIdentityTextV2: scope.selfIdentityTextV2, sessionKeyTokenLinesV2: scope.sessionKeyTokenLinesV2, preSleepWaitMsV2: scope.preSleepWaitMsV2, v2ToolEnabled: scope.v2ToolEnabled , readRoleState: scope.readRoleState});
    return buildWakeReminderPromptV2Impl(...args);
  }

  scope.deliverWake = createWakeDelivery({
    // enqueueForRetry 在 stage-07b 才装配，这里传 getter，别按值捕获 undefined。
    enqueueForRetry: (...a) => scope.enqueueForRetry?.(...a),
    addPendingWakeKey: scope.addPendingWakeKey, armPendingWakeLease: scope.armPendingWakeLease, dropPendingWakeKey: scope.dropPendingWakeKey, disarmPendingWakeLease: scope.disarmPendingWakeLease,
    deliverPrompt: scope.deliverPrompt, saveSocialV2State: scope.saveSocialV2State, setupSleepTimerV2: scope.setupSleepTimerV2, log: log,
  });

  // 函数体已搬到 src/bridge-wake-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendWakePromptV2Impl = null;
  // sendWakePromptV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 本回合刚做完整轮沉睡前观察后，多久之内不再排「回复检查」。
  // 3 分钟：她的观察窗口是 45s，加上发收尾话、收尾本身，一次回合通常 1~2 分钟收干净；
  // 超过 3 分钟说明这是新的一轮对话，该正常排检查。
  scope.REPLY_CHECK_SKIP_AFTER_OBSERVE_MS = 3 * 60 * 1000;
  /**
   * 刚确认过「下一次唤醒配置」（qq_mark_read / qq_set_wake_config 收尾）之后，
   * 多久之内不再排回复检查。
   *
   * 10 分钟：确认唤醒配置 = 她已经决定这轮结束了、安排好下次什么时候醒。这时候再排一个
   * 30 秒后的 replyCheck，等于刚躺下就被拽起来重开一轮。
   */
  scope.REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS = 10 * 60 * 1000;

  /**
   * 这一轮该不该排「回复检查」唤醒。
   *
   * 返回 null = 照常排；返回字符串 = 跳过原因（同时用于日志，排查时不用靠猜）。
   * 抽成纯函数是为了能直接从源码切出来跑测试（见 scripts/test-replycheck-after-goodnight.mjs）。
   *
   * 三道闸，任意一道命中就跳过：
   *   1) **已经道别**（2026-10-31）：对方或自己最后一句是明确收尾（晚安/拜拜/睡了…）。
   *      实测形态：新增账号 private:<qq-id> 说完「大叔晚安」→ 30s 后又被 replyCheck
   *      叫醒 → 她以为新一轮开始了，又发了一遍打招呼。真人不会说完晚安再自我重启。
   *   2) **刚确认过下一次唤醒配置**：她已安排好沉睡，不该被 30 秒后的定时器叫起来。
   *   3) **已经等过一轮静默**（2026-10-29 的旧闸，逻辑不变，只是搬进来）。
   *
   * 跳过是安全的：真有人回她，走的是**入站消息**唤醒（private/question/atMention/keyword…，
   * 由消息直接调度，优先级都高于 replyCheck），不依赖这个定时器。
   */
  // 函数体已搬到 src/bridge-reply-check-skip-reason-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.replyCheckSkipReasonV2Impl = null;
  // replyCheckSkipReasonV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // cancelReplyCheckV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-schedule-reply-check-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.scheduleReplyCheckV2Impl = null;
  // scheduleReplyCheckV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 会话此刻算忙的具体原因（只用于日志，避免排查时只能反复重启加猜）。 */
  // 函数体已搬到 src/bridge-busy-reason-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.busyReasonV2Impl = null;
  // busyReasonV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 她此刻是不是正挂着 qq_wait_for_messages（带租约，防异常残留把她锁死）。 */
  // isWaitBusyV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-is-conversation-busy-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isConversationBusyV2Impl = null;
  // isConversationBusyV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 唤醒原因可能带子类型（如 keyword:小鲸鱼、speaker:昵称），取冒号前的基名计算优先级。
  // wakePriorityV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 与「未读消息」无关的唤醒原因（定时器/引导）。这些原因在会话繁忙时被暂存后，
  // 不能用「unread 里还有没有对应 seq」来判断是否还要补发 —— 那一轮很可能已经把
  // 未读全部标读了，结果就是 timeout 定时器被静默丢掉、会话停在无定时器的静默态。
  scope.TIMER_WAKE_REASONS = TIMER_WAKE_REASONS;
  // isTimerWakeReason 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // pendingWakeTtlMsV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 繁忙期间暂存唤醒：**按原因折叠**，而不是每次唤醒都压一条。
   *
   * 旧实现按「原因 + seq」去重，群聊密集时每个新消息都会换一个 seq，于是同一种
   * `anyMessage`/`atMention` 能堆满 20 条；回合结束后每轮只 shift 一条，半小时前的
   * 旧唤醒会被一条条重新投递，模型反复看到同一段未读，就反复回同一句话。
   *
   * 现在同一原因只保留最新一条（seq/at 更新），消息类带时间戳供补发时判过期；
   * 定时器类保留时间戳但不按消息 TTL 丢弃（timeout 过期后仍要恢复睡眠定时器）。
   */
  // 暂存唤醒的观测账（2026-12-09 D 方案）：只做计数，不参与任何判定。
  // 通过 /api/status 暴露 pendingWakeStats，排查「堆积」时不用再靠日志行去数。
  scope.pendingWakeStats = { enqueued: 0, merged: 0, expired: 0, forcedDrain: 0, replayed: 0, watchdog: 0 };

  /**
   * 消息类唤醒原因的**单条合并**（2026-12-09 C 方案）。
   *
   * 旧实现按「原因」去重，但 anyMessage/question/atMention/keyword 各占一条，热聊时
   * 一次繁忙期仍会堆出 3~5 条同批消息的唤醒，回放时按最高优先级只唤醒一次——
   * 中间那几条纯占位、还要各自跑一遍 unread 精确匹配。
   * 现在消息类只保留一条：reasons 里存合并摘要，reason 取优先级最高那条（回放按它算优先级），
   * seq/firstAt 的语义与旧版一致（seq 取最大、firstAt 绝不刷新）。
   * 定时器类原因语义不同（与 unread 无关），保持原样一条一个。
   */
  // 函数体已搬到 src/bridge-merge-message-wake-reason-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.mergeMessageWakeReasonV2Impl = null;
  // mergeMessageWakeReasonV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-enqueue-pending-wake-reason-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.enqueuePendingWakeReasonV2Impl = null;
  // enqueuePendingWakeReasonV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 排队超时让位（2026-11-30 C 方案核心）。
   *
   * 背景：投递链在 busy 时把唤醒暂存进 pendingWakeReasons，只能等 turn/end 回放；
   * 群聊热聊的长驻留回合占着前面时，私聊消息实测卡了 7 分钟。兜底链 wake-guard
   * 又因为「上次回复刚过」拒绝补投，形成死结。
   *
   * 这里给队列装一个独立的排水定时器：最老一条等待超过 pendingWakeMaxWaitMs
   * （默认 90s）且**没有真实在途调用**时，拆掉软忙碌标记（pendingWakeKey /
   * pendingWakeTimer / turnAlive 残留）强制回放一次。
   * 真在途 = promptQueues.running/queued 或 qq_wait_for_messages 长轮询；
   * 这两种绝不打断，只延后复查，避免把在跑的模型调用掐掉。
   */
  // pendingWakeMaxWaitMs 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-oldest-pending-wake-at-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.oldestPendingWakeAtV2Impl = null;
  // oldestPendingWakeAtV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // hasRealInflightV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-arm-pending-wake-drain-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.armPendingWakeDrainV2Impl = null;
  // armPendingWakeDrainV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-drain-pending-wake-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.drainPendingWakeV2Impl = null;
  // drainPendingWakeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 暂存唤醒原因 + 日志降噪（2026-10-31）。
   *
   * 热群里「会话繁忙，暂存唤醒原因」实测每几秒一条（10-27 晚单小时 84 次），
   * 刷得像是系统在堆积任务。但 `enqueuePendingWakeReasonV2` 本身已经按原因去重
   * （同一原因只保留最新一条、队列有界 20 条），真正堆积的只是**日志行**。
   *
   * 做法：同一会话按 60 秒窗口汇总——窗口内首条照常打明细，其余静默计数；
   * 下一窗口开始（或下一条明细）时补一行「期间共暂存 N 条」。
   * 信息量一条不丢，噪音降一个数量级。
   */
  scope.PENDING_WAKE_LOG_WINDOW_MS = 60000;
  // 函数体已搬到 src/bridge-note-pending-wake-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.notePendingWakeV2Impl = null;
  // notePendingWakeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // privateWakeDebounceEnabled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-private-batch-window-ms.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.privateBatchWindowMsImpl = null;
  // privateBatchWindowMs 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-wake-schedule.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.scheduleWakeV2Impl = null;
  // scheduleWakeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 回合结束后补发「繁忙期间暂存」的唤醒原因。
   *
   * 两类原因必须分开处理：
   *   · 消息类（@/关键词/提问/私聊/拍一拍…）只有在那条消息还没被本回合处理掉时才补发
   *     （unread 里还能找到它的 seq）；
   *   · 定时器类（timeout/replyCheck/proactiveCheck/bootstrap/admin）与未读水位无关：
   *     那一轮很可能已经把未读全部标读，用 unread 判断会让「到点唤醒」被静默吞掉 ——
   *     timeout 时 sleepTimer 已被清空，结果是会话停在「sleepUntil 已过期、无任何定时器」。
   */
    // replayPendingWakeReasonsV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-setup-sleep-timer-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.setupSleepTimerV2Impl = null;
  // setupSleepTimerV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数




  /**
   * 主动开口用的「话题种子」（2026-11-16 老大：「可以主动，但不能胡言乱语，要会找话题」）。
   * 根因：提示词只写「主动开个话题」，她手上没料，就去抓三天前的旧梗（锅/白饭），
   * 或者带着情绪残留挤一句没头没尾的话（"被骂了"）。这里把**真实锚点**摆给她：
   * 对方最后一句话、现在几点、她最近说过什么（禁重复），再给三个可执行的抓手。
   */
  // 函数体已搬到 src/bridge-build-proactive-seed-block-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildProactiveSeedBlockV2Impl = null;
  // buildProactiveSeedBlockV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 亲密度（2026-11-16）：好感账本只会记录骂过/哄过的人，绝大多数关系是空的，
   * 所以这里用一个能落地的复合分（0~100）：
   *   ① 好感账本（有就加分，最高 40）
   *   ② 最近一周互相说过多少（对方 / 她自己各最高 25）
   *   ③ 她专门记过这个人的印象（+15）
   *   ④ 老大本人的私聊（有「我们的记忆」长期关系，+50，使满分可达 100）
   * 上限（2026-11-17 老大定）：老大私聊 100，其余会话（其他私聊 / 群聊）80。
   * 好感账本（affinity）读写逻辑不动，照常涨落；这里只调封顶。
   */
  // 函数体已搬到 src/bridge-intimacy-detail-of-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.intimacyDetailOfV2Impl = null;
  // intimacyDetailOfV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 亲密度的「慢速」处理（2026-11-16 老大：增长和下降都别太快）：
   * 原始分是按 7 天窗口实时算的，窗口一滚动就会跳（聊得多的那周滑出去 → 一天掉十几分）。
   * 这里把它当目标值，让落盘的 score 缓慢逼近：上涨每人每小时最多 1.5 分、
   * 下跌每人每小时最多 0.8 分（跌得比涨得慢，符合"关系冷了也不会一夜翻脸"）。
   */
  /**
   * 亲密度变动流水（2026-11-16 老大：情绪波动那一栏里也要看到亲密度变了多少）：
   * 情绪引擎的 history 只记 12 维情绪 delta，没有亲密度 —— 它是按会话实时算的、不是离散事件。
   * 所以在这里（平滑推进的唯一出口）落一条流水，面板按 from→to 展示；
   * 变化 <0.1 不记，避免每次巡检都刷一行噪音。
   */
  scope.INTIMACY_HISTORY_FILE = path.join(scope.STATE_DIR, 'intimacy-history.jsonl');
  // 函数体已搬到 src/bridge-record-intimacy-change-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordIntimacyChangeV2Impl = null;
  // recordIntimacyChangeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-smooth-intimacy-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.smoothIntimacyV2Impl = null;
  // smoothIntimacyV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数




  /**
   * 情绪 × 关系 联动（2026-11-16）：
   *   疲劳越高越不想开口；心情差时**不是一律闭嘴**，而是找关系好的人倾诉——
   *   对亲近的人概率反而 ×1.3，对关系一般的 ×0.3（不想跟不熟的人倒苦水）。
   */
  // 函数体已搬到 src/bridge-emotion-proactive-factor-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.emotionProactiveFactorV2Impl = null;
  // emotionProactiveFactorV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 从「她和这个人的真实记忆」里捡心念（2026-11-16 方案 A：老大要她从共同记忆里找话题）。
   * 原则：只摘真材料，不凭空造句——措辞留给她在本轮自己组织，这样说出来的是
   * 「上次你说…后来呢」，不是抓三天前的旧梗硬接。三个来源：
   *   ① 对方问过、她还没回的问题（近 48h，原文引用）
   *   ② 对方提过、已经过去 12~72h 的具体事（考试/面试/加班/体检…），适合问进展
   *   ③ 她自己许下的承诺（下次/明天/回头/发你…）
   * 纯函数：不改状态，方便被预览接口和定时巡检共用。
   */
  /** 把捡到的心念写进会话状态（去重、限 20 条），并打一条日志便于排查。 */
  // 函数体已搬到 src/bridge-harvest-into-state-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.harvestIntoStateV2Impl = null;
  // harvestIntoStateV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 求知边界（2026-11-27）：只查知识，不查人。心念层的问题短、来源杂，
  // 宁可少查一次，也不能把老大/群友的隐私词发去搜索引擎。
  scope.PRIVATE_SUBJECT_RE = /(qq号|微信号|手机号|电话号|身份证|银行卡|密码|验证码|真名|全名|住址|家庭地址|家庭住址|定位|开房|病历|工资|学号|工号)/i;

  /**
   * 自生学习题的种子源（2026-12-03）：从她自己见过的词 + 记过的兴趣里挑一个
   * 值得 deepening 的实词，交给 seedStudyQuestion 种成新题。只挑中文/英文词条，
   * 排除隐私词、纯数字、过短词。随机取，避免每次都种同一个。
   * @returns {string|null}
   */
  // 函数体已搬到 src/bridge-study-seed.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pickStudySeedImpl = null;
  // pickStudySeed 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 求知（2026-11-27）：从心念层取一条「还没搞明白」的问题，异步联网查答案并存回心念。
   * 入站与主动巡检共用：她不一定非要开口，也可以只是去把事弄明白。
   * 失败一律静默降级，绝不阻塞消息流。
   * @returns {string|null} 实际去查的词；null = 没有可查的
   */
  // 函数体已搬到 src/bridge-kick-mind-web-search.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.kickMindWebSearchImpl = null;
  // kickMindWebSearch 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-proactive-check.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.scheduleProactiveCheckV2Impl = null;
  // scheduleProactiveCheckV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-clear-social-v2-timers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.clearSocialV2TimersImpl = null;
  // clearSocialV2Timers 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-clear-all-social-v2-timers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.clearAllSocialV2TimersImpl = null;
  // clearAllSocialV2Timers 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // drainPromptQueue 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // drainAllPromptQueues 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 进程结束审批（2026-11-28 20:10 老大：「杀进程这个也可以给他，不过要经过我同意」）
//
// 链路：小吉调 `mcp__windows__Process{mode:'kill'}` → `qq-tool-restrict` 的 guard
// 拒绝，并把 `{pid,name,ts}` 写进 state/process-request.json（她手里**没有**真开关）
// → 这里轮询到新申请单就私聊推给老大 → 老大回「同意」→ **桥接**执行 taskkill。
//
// 为什么执行放在桥接、而不是把许可发回给她：审批入口不经过模型，她才没法自己批准
// 自己；kill 又不可逆，让「唯一能批准的人」和「唯一能执行的人」是同一个进程，
// 才好审计——pid、进程名、时间、结果各一条日志。
const PROC_REQ_FILE = path.join(scope.ROOT, 'state', 'process-request.json');
const PROC_YES = /^(同意|同意杀|可以|批准|准了|准|执行|杀掉|杀|行|好|ok|okay|yes|\/同意|\/批准)$/i;
const PROC_NO = /^(拒绝|不同意|不行|不要|别杀|算了|取消|否|no|\/拒绝)$/i;
let procReqNotifiedTs = 0;

function readProcessRequest() {
  try { return JSON.parse(fs.readFileSync(PROC_REQ_FILE, 'utf8')); } catch { return null; }
}


/** 由定时器调用：有新申请单就私聊推给老大（同一条申请单只推一次）。 */
async function pollProcessRequest() {
  const req = readProcessRequest();
  const ts = Number(req?.ts || 0);
  if (!ts || ts <= procReqNotifiedTs) return;
  procReqNotifiedTs = ts;
  if (!scope.cfg.ownerQQ) return;
  log(`[process-approval] 收到结束进程申请：${describeProcessTarget(req)}`);
  await scope.sendToQQ(`private:${scope.cfg.ownerQQ}`,
    `🐋 小吉想结束一个进程：${describeProcessTarget(req)}\n\n`
    + '回「同意」我立刻执行，回「拒绝」就作罢。只认你这条私聊，群里说不管用。');
}

/**
 * 老大私聊里的「同意/拒绝」。返回 true = 这条消息已被审批消费，不再进模型。
 * 申请单超过 10 分钟视为过期：既不执行、也不吞消息——避免老大半小时后随口一句
 * 「同意」把进程杀了。
 */
  let createHandleProcessVerdictImpl = null;
  async function handleProcessVerdict(...args) {
    if (!createHandleProcessVerdictImpl) createHandleProcessVerdictImpl = createHandleProcessVerdict({ PROC_NO, PROC_REQ_FILE, PROC_YES, execFileSync: execFileSync, fs: fs, describeProcessTarget: describeProcessTarget, log: log, readProcessRequest, sendToQQ: scope.sendToQQ });
  return createHandleProcessVerdictImpl(...args);
}

  // 工具授权令牌（2026-12-09）：只认老大本人；群里老大本人说也算，群友说「同意」不签。
  const TOOL_TOKEN_PATH = path.join(scope.STATE_DIR, 'tool-tokens.json');
  const TOOL_PENDING_PATH = path.join(scope.STATE_DIR, 'tool-auth-pending.json');
  // 函数体已搬到 src/bridge-issue-tool-token.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let issueToolTokenImpl = null;
  function issueToolToken(...args) {
    if (!issueToolTokenImpl) issueToolTokenImpl = createIssueToolToken({ fs: fs, TOOL_TOKEN_PATH , STATE_DIR: scope.STATE_DIR});
    return issueToolTokenImpl(...args);
  }
    // 上提：这些名字原来在切块里声明，块外还要用，改由阶段函数回填
    let RITUAL_FILE;
    let maybeScheduleMorningRitualImpl;
    let pumpMux;
    // 活视图：给 bridge-stage-01b.js 用的 main 作用域
    let runStage01bView = null;
    const getRunStage01bView = () => {
      if (!runStage01bView) {
        runStage01bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
      get RITUAL_FILE() { return RITUAL_FILE; }, set RITUAL_FILE(v) { RITUAL_FILE = v; }, TOOL_PENDING_PATH, appendSocialV2Message,
      appendSocialV2Poke, appendToolLog, buildWakeReminderPromptV2, evaluateWakeTriggerV2, handleProcessVerdict, isQuoteTargetSelf, issueToolToken,
      markStableInjectDirty,
      get maybeScheduleMorningRitualImpl() { return maybeScheduleMorningRitualImpl; }, set maybeScheduleMorningRitualImpl(v) { maybeScheduleMorningRitualImpl = v; },
      pollProcessRequest, get pumpMux() { return pumpMux; }, set pumpMux(v) { pumpMux = v; }, recordToolCallAxis, sanitizeToolArgs,
        }));
      }
      return runStage01bView;
    };
    if (await stageNS01b.runStage01b({ scope: getRunStage01bView() })) return;
  function maybeScheduleMorningRitual(...args) {
    if (!maybeScheduleMorningRitualImpl) maybeScheduleMorningRitualImpl = createMaybeScheduleMorningRitual({ log: log, fs: fs, scheduleWakeV2: scope.scheduleWakeV2, cfg: scope.cfg, RITUAL_FILE , STATE_DIR: scope.STATE_DIR});
    return maybeScheduleMorningRitualImpl(...args);
  }
  maybeScheduleMorningRitual();

  await pumpMux();

  return false;
}
