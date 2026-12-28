// 跨域状态容器（2026-12-15 第五刀从 bridge.js 的 main() 搬出）。
//
// 只收「纯空容器」：const + new Map()/new Set() + 无初始化参数。
// 两类收不了，别往里塞：① let 基本值（ESM import 绑定只读，回写会 TypeError）；
// ② 依赖 cfg 的初始化（模块顶层先于 main 执行，那时 cfg 还没加载）。
// 搬完之后 main 和各个路由模块 import 到的是同一个实例，.set/.get/.clear 语义完全不变。

export const collectors = new Map();

export const queued = new Map();

  // 待应答的提问/审批：convKey -> pending
export const pending = new Map();

  // 最近一次发送是否全部成功（按 key）。调用方据此决定要不要刷新「我发过言了」的时间戳 ——
  // 旧实现把发送失败吞成一行日志后**照常 resolve**，于是调用方以为发言成功，
  // 更新 lastAiReplyAt / 活跃调度，实际群里什么都没收到，而且只有一行滚动日志能看出问题。
export const lastSendFailed = new Map();

export const turnGates = new Map();

  // 发送幂等台账（2026-11-01）：key -> [{text, ts}]，sendToQQ 真发出后记账，
  // isDuplicateSend 按窗判重。只存最近 50 条/会话，超窗条目在判重时惰性清理。
export const recentSendLedger = new Map();

  // ── 输入侧脱敏（2026-11-24，默认关闭）────────────────────────────────
  // 开关：config.security.redactInbound === true。关闭时下面两个函数直接原样返回，
  // 不分配 map、不改任何文本，行为与改造前一致。
  // 打开后：发给模型的 prompt 里手机号/身份证/银行卡换成 ⟦PHONE_1⟧ 这类占位符，
  // 模型回复再经过 sendToQQ 时按同一会话的占位符表回填。
export const inboundShield = new Map();

export const capacityRetryState = new Map();

  // 2026-11-15：码道并发槽占满的「已等过一次」标记（key -> 上次等待的时间戳）。
  // 用时间戳而不是布尔，是为了让它自然过期：5 分钟内没有再撞，就算新的一轮。
export const codeartsConcurrencyWaits = new Map();

  // 2026-11-20：压缩摘要档额度耗尽「连续第几次」。
  // 摘要档（qoder 这类）是真死了，不是会话档坏；隔离它之后仍连续撞墙，说明这条压缩通路
  // 一个活档都没有，继续每 15s 重试只是白烧回合（11-20 18:09~18:16 连撞 8 次就是这么来的）。
  // 连续 3 次（10 分钟内）就换新会话——recoverPromptOverflow 自带 10 分钟冷却，不会连环重置。
export const compactQuotaStreak = new Map();

  // 会话模型应用去重：每个 DSH 会话在本进程内只 selectModel 一次；
  // 控制台热切换思考强度时递增 modelSelectionEpoch，使旧记录失效并在下一条消息重新应用。
  // 四种 QQ 模式共用 DSH 会话，统一强制使用多模态模型 DeepSeek-V41-Flash（id: deepseek-flash）；
  // 它同时支持 text/image 输入，取代已下线的 deepseek-v4-flash-vision-exp。
export const modelAppliedSessions = new Map();

  // 2026-11-04：记录「这个会话上一次真正设成了什么模型」。
  // 失败归因必须用它，而不能用降级光标——光标在失败那一刻已经推进到下一档了，
  // 拿光标当"失败档"会把下一档也判成额度耗尽，一次性隔离掉整条链上的好 provider
  // （实测 00:08 把 zhipu/bailian/hfapi 全隔离了，全都不是它们的问题）。
export const sessionModelCache = new Map();

export const promotionBalanceSamples = new Map();

  // ── 模型降级链（2026-10-29 用户要求）──────────────────────────────────────
  // 优先级固定为：hfapi 公益中转 → 百炼抵扣券 → 其他免费模型 → 本人 deepseek 账号（最后兜底）。
  // 为什么只能在这里做：DSH 的 compaction.modelPolicies 是按 provider/model **精确匹配阈值**
  // 的调优表（源码 resolveTargetPolicy 用 === 比对），不构成降级链；provider 层也没有 fallback 配置。
  // 所以降级放在桥接：模型侧失败（429/503/鉴权/模型不存在）时把游标推向下一位，
  // 下次唤醒 selectModel 就会换路由；成功稳定 30 分钟后再尝试回到链头（避免一次 429 就永久降级）。
export const modelChainCursor = new Map();

export const modelChainDemotedAt = new Map();

export const modelChainCapFails = new Map();

  // 失败冷却（2026-11-02）：不管什么原因失败，冷却期内**所有**唤醒入口都不再发请求。
  // 为什么需要这层：scheduleCapacityRetry 的指数退避只管「它自己排的那一次」，
  // 而 replyCheck / question / 主动机会 / 补排 各自都能独立发起回合——实测 19:28-19:34
  // 每 2 秒就有一对「出错 + 15s 后重试」日志，退避被彻底架空，白打 502 次 429。
  // 冷却结束时间与退避时间对齐，所以正常路径不受影响。
export const modelFailureCooldown = new Map();

  // 每档最近一次失败时间（按 provider/model 记，跨 key 共享）。
  // 升档时用它跳过仍在冷却期的档位：没有这张表就只能盲跳回链头，
  // 链头还挂着 429 会立刻再降一次，体感「只会降级不会升级」（2026-11-02 老大反馈后修）。
export const modelTierFailAt = new Map();

export const modelTierQuarantine = new Map();

export const tierQuotaStrikes = new Map();

  // provider 级隔离：同 provider 共用一个 key/账号，额度与鉴权都是账号级的。
  // 只隔离单档等于让同 provider 的下一个模型接着撞墙——LongCat 只有一档看不出来，
  // hfapi 有四档、zhipu 有多档，一撞就是一串日志。
export const modelProviderQuarantine = new Map();

  // 限流短冷却：不落盘，重启就重试（成本低），与「按天隔离」是两个量级。
export const modelTierCooldown = new Map();

export const tierThrottleStreak = new Map();

  // ══ 通用网关闸门（2026-11-29）══════════════════════════════════════════════
  // 网关直连上游，绕过了桥接会话级的 tightenTierConcurrency；没有这层闸门，
  // 批量任务能瞬间把智谱 2 路并发打满、或把 hfapi 8rpm 撞成 429 风暴。
  // 三个信号：provider 并发、provider RPM、以及「重试预算」（重试流量≤10%）。
export const gwProviderInflight = new Map();

export const gwProviderRpm = new Map();

export const gwRetryStats = new Map();

  // ══ 插件式 provider 的会话代理（2026-11-15）══════════════════════════════════
  // 果办之外还有一类 provider（qoder）三条路全堵：
  //   · 上游不是 OpenAI 兼容：qoder 网关实测 `/v1/chat/completions` → 404；
  //   · 插件本机 shim 端口与 Bearer secret 都是进程内随机，外进程拿不到；
  //   · DSH 自己的 /v1 只解析 router 组合，而组合又不认插件注册的 provider
  //     （实测 `combo "qoder-light": all models unavailable`，果办的 hw-* 组合同样 503）。
  // 唯一走得通的是借会话：建一条专用会话 → selectModel → prompt → 收事件流取正文。
  // probe-model-live.mjs 已证明这条链能拿到完整回复。
  //
  // 保活与自愈（这段是本方案的主要风险点，按「宁可重来也不要泄漏」设计）：
  //   · 每个 provider 复用同一个 sessionId，不每轮新建（否则几天就堆几十个空会话）；
  //   · 模型变了才重新 selectModel；
  //   · selectModel / prompt 任一失败 → 丢掉缓存、重建一次（只重试一次，避免打转）；
  //   · 每次调用有硬超时，到点 abort 事件流，交回上层降档。
export const pluginProxySessions = new Map();

  // 会话代理的「等回话」回调：由主事件泵按 frame.sessionId 投喂。
  // 必需这么做的原因（2026-11-15 实测）：桥接这个 client 的 mux 已被主泵独占消费，
  // 代理里再开一条 api.events.mux 会立刻结束（拿不到任何帧），表现为「回合无正文」。
export const pluginProxyWaiters = new Map();

  // ── 逐档失败记录（升档安静期用）──────────────────────────────────────────
  // modelTierFailAt 只留「最后一次」时间，不足以判断「这档是不是反复挂」。
  // 反复挂的档即使探针说 1 token 可用，也不该马上把整段上下文压上去——
  // 那正是「升上去→失败→降下来」来回弹的来源。这里留最近一小时的时间戳。
export const modelTierFailLog = new Map();

  // 跨会话失败账本：tierHealth 的事件不带会话标识，光看「失败几次」分不清
  // 是「一个会话在退避重试」还是「多个会话都在撞同一档」。这里按 key 去重。
export const recentTierFailKeys = new Map();

export const tierHealth = new Map();

export const smartLastSwitchAt = new Map();

  // 1261（上下文超限）连续次数：第一次给 dsh-world 压缩一次机会，第二次仍超限才换会话。
  // 与 modelChain 的模型切换完全无关——1261 是窗口装不下，换更小窗口模型只会更糟。
export const promptOverflowStreak = new Map();

  // 2026-11-04：升档「刚发生」的时间戳，用来识别「同一回合的余震」。
  // 根因（老大反馈「大模型换小模型还是会出现问题」，实测日志 02:07:43→02:07:46）：
  //   131K 档涨到 10.6 万 → 1261 → 升到 1M（只改 cursor，**当前回合并不会换模型**，
  //   真正切模型要等下一次唤醒时 ensureChatModel 才执行）→ 同一回合在旧模型上又 1261
  //   → streak 直接变 2 → 判定「压缩无效」→ 退役会话。
  //   新会话注入记忆后再次贴顶 → 十来分钟一轮，无限循环。
  // 所以：升档后 90 秒内的再次 1261 不算证据，它只说明旧模型还没被换掉。
export const promptOverflowAscendAt = new Map();

  // 读会话当前模型：session/projections 一元 RPC（非激活读取，不跑回合）。
export const sessionModelReadCache = new Map();

export const tierCapPenalty = new Map();

export const providerCapPenalty = new Map();

export const concurrencyMovedAt = new Map();

export const rateMovedAt = new Map();

  /**
   * 当前会话的上下文规模（tokens）。
   *
   * 数据源是 token 账本的逐轮明细：`cacheMiss + cacheHit + cacheWrite` 就是这一轮
   * 实际发出去的 prompt 长度，比任何按字数估算都准（实测群会话 18.4 万，
   * 而按消息字数估会差一倍以上）。
   *
   * 取不到（新会话、账本还没记）返回 0，调用方应把 0 当作「任何窗口都装得下」。
   */
  // 每个 key 最后一次观测到的上下文体积（不依赖 tokenLedger 的 500 条滑动窗口）。
  // 为什么需要：私聊可能一两个小时才说一句话，等它再唤醒时早已滑出 recent(500)，
  // currentContextTokens 会返回 0 → 选档又退化成「不看窗口」→ 又先撞一次 1261 才纠正。
  // 上下文只会涨不会无故掉（压缩/换会话除外），所以缓存 6 小时是安全的；
  // 换会话时由 retireSession 主动清掉，避免拿旧的大体积去挑没必要的大窗口。
export const keyContextCache = new Map();

  // ── 大上下文切小窗口的「保护切换」（2026-11-04，老大明确要求）──────────
  // 为什么不是一律交给 DSH 压缩：
  //   · 压缩本身要一次完整摘要调用（秒级到十几秒），连降两档就是两次；
  //   · 压缩比 3 倍时摘要质量会崩——丢掉的比留下的多，她还不如忘干净重开；
  //   · 压完仍然贴着阈值跑，下一轮多聊几句又超，反复压缩就是「库库报错」的体感来源。
  // 换新本子（retireSession + carryOver 尾巴）反而是最干净的：新会话几千 token 起步，
  // 不会 1261，后续每轮都便宜。
export const windowShrinkRotatedAt = new Map();

export const compactionRotatedAt = new Map();

export const pendingRotateOnTurnStart = new Set();

export const tailRewindAt = new Map();

  // 模型侧失败的统一决策（2026-10-30 抽出，便于单测）：
  // · 硬路由错误（401/密钥失效/模型下线）→ 立即 advanceModelChain 换供应商，并清零容量计数；
  // · 容量错误（503/429/过载）→ 累计连续失败次数，未达 MODEL_CHAIN_CAP_FALLBACK_N 就停在同模型退避重试，
  //   达阈值才 advanceModelChain。这样高峰瞬时过载不会被误判为「这家不行」而滑向付费账号。
export const allFailStreak = new Map();

  // 每个 key 只允许存在一个 park 定时器。
  // 旧版每次 park 都 new 一个 setTimeout、旧的不清，同一个 key 挂 3 次就是 3 个定时器，
  // 到点各自把光标改到不同的档，表现为「自己跟自己抢模型」——这也是「又跳回去了」的来源之一。
export const allFailTimers = new Map();

export const sessionOnVisionModel = new Map();

  // 「这一轮借了能看图的档」的会话（2026-11-17）：下一轮没图时据此切回链当前档，
  // 保证「为了看图借档」不会静默变成「永久换模型」。
export const visionBorrowed = new Set();

  // 借了就留着（2026-11-28，老大拍板）：为看图切到识图档后，**本会话不再切回链档**。
  // 依据：每次换模型，上游提示词缓存整段作废。实测 22:36 纯文字回到链档首轮
  // miss 128795 / hit 42 —— 13 万 token 按全价重算；一张图 = 去程 + 回程两次全废，
  // 正好对应「十几分钟回一句」。现在一张图只废一次缓存，之后文字轮全程命中。
  // 清理时机：会话退役（换本子）、档位降级、超过 STICKY_VISION_MAX_MS。
export const sessionStickyVision = new Map();

  // 一代/普通模式的图片/表情元数据存储：key -> Map<messageId/seq, media[]>
  // 二代模式则直接存在 socialV2 会话的 recentMessages/unread 消息对象上。
export const messageMediaStore = new Map();

  // 二代会话见过的 forward id（有界，避免 recentMessages 滚动淘汰后无法读取刚见过的转发）
export const seenForwardIds = new Map();

  // key -> 最近一条入站消息的说话人 QQ。
  //
  // 为什么需要这张表（2026-10-30 修正）：二代（reserved2）走的是 appendSocialV2Message
  // 这条独立链路，它在 appendRecentMessage 之前就 return 了 —— 所以 social.recentMessages
  // 在二代下**从来不更新**，唤醒注入从那里取说话人只会永远拿到空。
  // 不持久化：这个值只在进程内、只对「这一轮是谁引起的」有意义，重启后下一条消息就会覆盖。
export const lastSpeakerQq = new Map();

  // ── 入站事件去重（2026-12-11，抄作业：Hermes / imrelay 的 MessageDeduplicator）──
  // 为什么要：上游重连、补历史、QQ 多端同步都会把**同一条消息**再投一次。以前入口没有
  // 任何 message_id 去重（只有红包那一条）—— 同一条再投就会拿到新 seq、再排一次唤醒，
  // 于是她对同一句话回第二遍。线上 12:21:52 与 12:22:19 两次「在吗」、12:22:30 与
  // 12:23:39 两次「中午好」，形状与"重投"一致（口说无凭，去重后这类成对消息会直接消失）。
  // 参考实现（kupas/imrelay 的 Deduplicator）：`Map<id, ts>` + TTL + max_size，
  // 空 id 一律不算重复（没东西可比，宁放不拦）。
  // 只在进程内：重投都发生在几分钟内，重启后第一条消息本来就会覆盖，不值得落盘。
  // 故意不做「按内容指纹兜底」：本平台每条消息都带 message_id；按内容兜底会误杀
  // 「同一个人隔三十秒又说了一句『好的』」这种真人重复。
export const inboundSeen = new Map();

export const socialV2CheckReported = new Set();

  // ── 二代仿真：操作者预写的「初始提示词」（每个会话一份，只在首次唤醒时注入） ──────
  //
  // 用途：让操作者在控制台提前告诉 AI「这个群是什么圈子、什么氛围、有什么忌讳」。
  // 为什么单独一个文件、而不是塞进 social-v2.json 的会话状态：
  //   · 会话状态会被 /api/session/reset 与 /api/socialV2/reset 整体删除，而这份是操作者
  //     手写的配置 —— 重置一次 AI 上下文不该把它一起清掉；
  //   · 控制台需要能在群还没说过话（连会话状态都还不存在）时就写好。
  // 为什么只在首次唤醒（bootstrap）注入：这是一份「接入这个群时的背景介绍」，每轮都塞
  // 既白烧 token，又会让 AI 把它当成新指令；首次唤醒后它已在 DSH 会话上下文里。
export const initialPrompts = new Map();

  // key -> { at, maxSeq, count }：记录上一次补唤醒对应的是哪一批未读。
  // 2026-11-07 修「回复消息重复处理」：旧版只看 8 分钟冷却，不看补的是不是同一批。
  // 模型漏调 mark_read 时，同一批 19/21 条未读每 8 分钟被重新内联进快照一次
  // （00:04 / 00:12 / 00:20 / 00:25 / 00:34 连补 5 次），于是同一个塔罗牌话题
  // 被反复回三轮、repeat-guard 拦下「最近第 3 句话一模一样」。
  // 新口径：同一批未读（maxSeq 未变）补唤醒后若 AI 已回过话，直接确认已读并不再补；
  // 没回过话（模型失败/DSH 重启）最多再补一次，保住「别让会话失声」的初衷；
  // 一旦来了新消息 maxSeq 变大，计数归零，正常补唤醒不受影响。
export const staleUnreadWakeAt = new Map();

export const desktopEventSeen = new Set();

export const privateTurnWatchdog = new Map();

  // QQ 群成员名片/昵称缓存：@ 段解析用，避免每条消息都调一次 OneBot API。
export const groupMemberNameCache = new Map();

  // 群成员集合缓存：用于「拍一拍目标必须是本群成员」的校验。
  // 不校验的话，群友只要让 AI 传一个任意 QQ 号，桥接就会向网关发 group_poke，
  // 等于把机器人账号变成任意 QQ 号的探测/骚扰工具（工具描述里承诺了白名单约束）。
export const groupMemberIdsCache = new Map();

  // ── @ 目标解析（2026-10-28）：让她能「主动点名」，而不是先查 QQ 号再回来填 ────────
  // 背景：底层 atUserId 一直是通的，但要求她先调 qq_get_group_members 查到数字、
  // 再回头拼进发送参数。现实是她宁可打一句「小明你昨天说的那个」也不会去查号——
  // 这个能力等于不存在。现在多一条 atName：按群名片/昵称匹配，唯一命中就 @ 出去。
export const groupAtMembersCache = new Map();

  // QQ 引用/回复解析缓存：messageId -> { sender, text, ts }，避免每条引用都调一次 OneBot API。
export const replyInfoCache = new Map();

export const pendingWakeLogState = new Map();

// 单一状态对象（2026-12-16）：main() 的顶层声明全挂 S 上，阶段模块拿到的 scope 就是 S。
export const S = {};

// 「定时器类唤醒原因」白名单：原本是 main() 里的常量，位置在 stage-02b 消费点之前。
// 拆分时它被搬到 stage-01（main 里最晚执行的一段），而消费方 stage-02b 在它之前跑 →
// `scope.TIMER_WAKE_REASONS.has is not a function`（test-audit-regressions R4）。
// 挪到状态模块里，两个 stage 直接 import，与执行顺序脱钩。
export const TIMER_WAKE_REASONS = new Set(['timeout', 'replyCheck', 'staleUnread', 'proactiveCheck', 'bootstrap', 'admin', 'morningRitual', 'videoJobDone', 'memeDone']);

