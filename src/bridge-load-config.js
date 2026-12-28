import path from 'node:path';

// loadConfig 工厂：config 读取 + 自愈 + 归一化（从 bridge.js 搬出，依赖按 deps 注入）
// 背景：bridge.js 拆到 5k 档后，这是主文件里最大的一块纯函数（约 565 行），依赖全部可注入。
export function makeLoadConfig(deps) {
  const {
    ROOT, selfHealConfig, readJsonSafe, normalizeOwnerQQ, normalizeIdList,
    discoverDshLaunchToken, normalizeReasoningEffort, REASONING_EFFORT_DEFAULT, log,
    ROLE_INJECT_MAX_CHARS_DEFAULT, applyRoleInjectLimit,
  } = deps;

  // 「顶层键没进运行时」只提醒一次：热重载/每条消息都会重新 loadConfig，重复打会把日志刷满。
  // 已告警过的「没进运行时」键名。2026-12-24 由布尔改成 Set：布尔只能表达「报过」，
// 第一次报完就永久闭嘴，之后再有人往 config.json 加一个没接线的键，就永远看不到告警了。
// 按**键名**记账，每次只报这次新冒出来的，已报过的仍不重复（噪音口径不变）。
const warnedMissingKeys = new Set();

  function loadConfig() {
  const p = path.join(ROOT, 'config.json');
  // 读取前先自愈：同时覆盖「启动时 fail-fast」与「热重载」两条路径（两者都走 loadConfig），
  // 文件损坏时自动修复，避免 2026-11-03 那种「配置热重载失败 → 全会话 Connection error」连锁。
  selfHealConfig(p);
  const file = readJsonSafe(p, null, true);
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error(`配置格式错误：${p}`);
  const cfg = {
    // 2026-12-23：身份票配额（每小时/每天能说几句）。这里必须显式抄一遍——
    // cfg 是白名单对象，config.json 里手写的键不会被自动带过来（见本文件 L301 注释）。
    // 现场：昨天在 config.json 写了 identity.limits=24，重启后放行日志仍然是「1/6」，
    // 因为 identity 段在这一步就被吃掉了，normalizeLimits 只能回退代码里的 6。
    identity: {
      ...(file.identity ?? {}),
      limits: { ...(file.identity?.limits ?? {}) }
    },
    dsh: {
      baseUrl: 'http://127.0.0.1:3080',
      // 2026-10-25 实测 DSH 模型目录：provider 名是 deepseek-account（DeepSeek 账号 OAuth），
      // 不存在 deepseek-official —— 旧默认会让 selectModel 永远失败（session/model-unavailable）。
      provider: 'deepseek-account',
      // 多模态模型：DeepSeek-V41-Flash（DSH 模型目录里 inputModalities 含 image）。
      // 旧默认 deepseek-v4-flash-vision-exp 已被取代；config.json 未配置时用此兜底。
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      // 兼容新版 DSH 的 API 鉴权：如果 DSH 升级后要求非浏览器客户端带 token，
      // 在这里配置 token；默认走 Authorization: Bearer <token>。
      authToken: '',
      authHeader: 'authorization',
      authPrefix: 'Bearer',
      // 是否允许把 DSH launch token 发往非回环地址（默认 false：那是进程启动凭据）
      allowRemote: false,
      ...(file.dsh ?? {})
    },
    snowluma: { wsUrl: 'ws://127.0.0.1:3001', accessToken: '', ...(file.snowluma ?? {}) },
    // 空 => 每个会话在 state/agents/<key> 下建独立工作目录
    sessionCwd: file.sessionCwd ?? '',
    agentPreset: file.agentPreset ?? 'qq-chat',
    workspaceTitle: file.workspaceTitle ?? 'QQ 聊天',
    ownerQQ: normalizeOwnerQQ(file.ownerQQ),
    allow: {
      private: normalizeIdList(file.allow?.private ?? file.allow?.privates ?? []),
      groups: normalizeIdList(file.allow?.groups ?? file.allow?.group ?? [])
    },
    deny: {
      private: normalizeIdList(file.deny?.private ?? file.deny?.privates ?? []),
      groups: normalizeIdList(file.deny?.groups ?? file.deny?.group ?? [])
    },
    // 私聊/群聊均未配置白名单时是否放行所有（true 时启动会打警告）
    allowAllWhenEmpty: file.allowAllWhenEmpty === true,
    ackMessage: file.ackMessage ?? '🤔 收到，正在思考…',
    sendDelayMs: file.sendDelayMs ?? 300,
    questionTimeoutMs: file.questionTimeoutMs ?? 5 * 60 * 1000,
    consolePort: file.consolePort ?? 3100,
    consoleToken: file.consoleToken ?? '',
    // 价目表覆盖项（可选）。留空即用 src/model-prices.js 的官方默认价。
    pricing: file.pricing ?? null,
    // 语音听感（2026-11-25）：让 voice-asr 在转写之外，再听出语气/笑声/语速。
    // 音色档案（voice.timbre）：按说话人问一次「性别/年龄段/音区」，攒够样本冻结复用。
    // 注意 voice-asr.js 是**自己热读 config.json** 的（它也被 verify 脚本单独 import，
    // 拿不到 loadConfig 的上下文），这里只是为了让它成为合法顶层键、并能被
    // config-verify 校验；两处读的是同一份文件同一节点，不会打架。
    voice: {
      tone: {
        enabled: true,
        model: 'qwen3-omni-flash',
        maxChars: 20,
        maxConcurrent: 2,
        ...(file.voice?.tone ?? {})
      },
      timbre: {
        enabled: true,
        samples: 3,
        ...(file.voice?.timbre ?? {})
      }
    },
    // 离场自主生活总闸（T1–T9 观测 + M4 执行器）：透传给自主 CLI 与 gate API 消费。
    // 默认 absent = 关；显式 enabled=true 才进入自主流程。loadConfig 认识它，config-verify 才不判死配置。
    autonomous: file.autonomous ?? null,
    // 自我层（C 期 / C8 自发时段）：self-lib / self-spontaneous-lib 直接读 cfg.self。
    // 这里不搬这一块，config.json 里写的 self.enabled / self.spontaneous.* 会被静默忽略，
    // C8 真跑开关就永远只能是代码默认值——配了等于没配，而且零报错（和 experience 同一个坑）。
    self: { ...(file.self ?? {}) },
    // 2026-12-06 内容源 / 欲望账本 / 出口检查：三块都由各自 lib 热读 cfg，config-verify 也认。
    content: { ...(file.content ?? {}) },
    desire: { ...(file.desire ?? {}) },
    egress: { ...(file.egress ?? {}) },
    // 2026-12-08：有价值决断主动提醒。派发脚本直接读 config.json，这里透传只为
    // config-verify 认账（写了就真生效，不当未知键 fail）。
    ownerReminder: { enabled: true, barkUrl: '', escalateDays: 3, ...(file.ownerReminder ?? {}) },
    security: {
      interceptNotify: true,
      ...(file.security ?? {})
    },
    slang: {
      enabled: true,
      extractMinMessages: 10,
      extractCooldownMs: 5 * 60 * 1000,
      // 2026-11-20 黑话库治理：提取结果先不直接入库。同一个词至少被提取到
      // admitMinCount 次才建条目（没到的只在内存里计数），从源头挡住
      // 「出现一次就占一条、2000 条永远爆满、九成是待研究噪声」的老问题。
      admitMinCount: 3,
      // 只有出现次数达到该值的候选才自动联网研究：研究要花 token，低频词不值。
      researchMinCount: 10,
      // 僵尸候选清理：无释义、出现次数 ≤1、超过 N 天没动过 → 归档出主库（冷档仍可查）。
      staleCandidateDays: 7,
      injectMax: 8,
      learnerPreset: 'qq-chat',
      workspaceTitle: 'QQ 黑话学习',
      autoResearch: true,
      ...(file.slang ?? {})
    },
    social: {
      enabled: true,
      // 启动阶段（观望）
      triggerProbability: 0.1,        // 普通消息触发进入活跃的概率
      contextWindow: 20,              // 触发/活跃回复时附带的上下文条数
      // 活跃阶段（对话进行中）
      activeCheckMinMs: 10 * 1000,    // 活跃期检测间隔范围（当前控制台保存值）
      activeCheckMaxMs: 30 * 1000,
      activeReplyDelayMinMs: 2 * 1000, // 活跃期回复延迟范围（当前控制台保存值）
      activeReplyDelayMaxMs: 8 * 1000,
      // 活跃超时主动退出（防止活跃群中一直保持活跃）
      activeDurationEnabled: true,     // 总开关：是否启用“活跃超过时长后主动收尾退场”
      activeDurationMinMs: 15 * 60 * 1000, // 活跃状态最长持续时间下限（进入活跃那一刻起算，分钟）
      activeDurationMaxMs: 30 * 60 * 1000, // 活跃状态最长持续时间上限（分钟）
      // 冷场处理
      idleWindowMs: 6 * 60 * 1000,    // 活跃期多久没人说话算冷场
      idleRetryProbability: 0.25,     // 冷场时 AI 继续说一句（试探群友意愿）的概率
      idleRetryWaitMs: 2 * 60 * 1000, // 试探后等待回应的窗口，仍无人说话则 100% 回观望
      // 二期：观望阶段主动开话题（第三种触发）
      proactiveEnabled: true,         // 总开关
      proactiveIdleThresholdMs: 30 * 60 * 1000, // 群安静多久才进入可判定状态
      proactiveCheckMinMs: 45 * 60 * 1000,      // 判定间隔范围
      proactiveCheckMaxMs: 90 * 60 * 1000,
      proactiveProbability: 0.2,      // 每次判定的成功概率（小概率开口）
      // 选择性沉默/退让
      skipProbability: 0.15,          // 普通闲聊沉默概率（当前控制台保存值）
      surrenderProbability: 0,        // 已弃用：桥接不再直接生成退让短句（避免割裂），保留字段兼容旧配置
      // 「该不该开口」评分器（2026-11-20）：三处随机掷骰子的替代层，细节见 src/wake-score.js。
      //   mode = shadow  只记录"如果按评分会怎样"，行为完全不变（默认，先拿一天真实分布再校准阈值）
      //   mode = gate    骰子必须掷中 **且** 分数够才开口 —— 只会比现在更省，不会更贵
      //   mode = replace 分数说了算，不再掷骰子（建议只用在主动开话题/冷场试探这类低频场景）
      //   mode = off     完全退回老逻辑
      // ⚠️ 控制台保存 social 段时若不带本子对象，这里会回落到默认值——回落成 shadow 是无害的，
      //    但别以为"改过就一直在"，改完去 config.json 里确认一眼。
      wakeScore: {
        enabled: true,
        mode: 'shadow',
        jitter: 6,
        nightFrom: 0,
        nightTo: 7,
        scenes: {
          idleMessage: { base: 20, threshold: 55 },
          proactive: { base: 5, threshold: 50 },
          idleRetry: { base: 20, threshold: 45 }
        }
      },
      // 摘要与展示
      maxReplyChars: 500,             // 单条 QQ 消息安全长度上限（防 AI 出 bug；分句交给 AI 用空格控制）
      mustReplyKeywords: ['deepseek', '小鲸鱼', '大肥鱼', '鲸鱼', 'd指导', '在吗'],
      // 真人式多消息分条发送：按空格分句，AI 用空格表示“这里要分成下一条”
      burstEnabled: true,             // 总开关：是否允许按空格拆成多条 QQ 消息
      burstIntervalMinMs: 1000,       // 条间随机间隔下限（毫秒）
      burstIntervalMaxMs: 3000,       // 条间随机间隔上限（毫秒）
      longGapProbability: 0.1,        // 长间隔概率（当前控制台保存值）
      longGapMinMs: 2500,             // 长间隔下限（当前控制台保存值）
      longGapMaxMs: 5000,             // 长间隔上限（当前控制台保存值）
      ...(file.social ?? {})
    },
    socialV2: {
      enabled: true,
      autoReplyCheckMs: 30000,
      agentPreset: 'qq-chat-v2',
      provideRecommendations: true,
      // 人设增量注入（2026-11-24）：同一会话里人设只在首次/被改动/换会话/压缩后/每 N 轮
      // 整份重发，其余轮次只留一行指针，省下每轮 1.5 万字。设 false 一键退回每轮全量。
      roleInjectIncremental: true,
      roleFullRefreshRounds: 8,
      // 静止条款节流（2026-11-24）：唤醒 prompt 里那些每轮逐字相同的段落（宪法摘要、
      // 常驻规则、措辞纪律、表情/空间用法、我们之间的事）只在首次/改动/换会话/压缩后
      // 整段重发，其余轮次换成一段点名省略项的指针。实测每轮省 ≈6k 字。设 false 退回全量。
      repeatInjectIncremental: true,
      tools: {
        getPrompt: true,
        getUnread: true,
        getRecent: true,
        socialState: true,
        sendGroup: true,
        sendPrivate: true,
        reply: true,
        sendBurst: true,
        sendMessage: true,
        waitMessages: true,
        feedback: true,
        getMyRecent: true,
        getMessageDetail: true,
        getActiveMembers: true,
        listFriends: true,              // 好友列表（只读，默认只返回白名单内可私聊的好友）
        setWakeConfig: true,
        markRead: true,
        memory: true,
        getImages: true,
        getForwardMsg: true,
        sendPoke: true,
        listStickers: true,
        getStickerImage: true,
        sendSticker: true,
        setStickerRemark: false,
        stickerNote: true,
        collectSticker: true,
        getSelfImage: true,
        generateImage: true,
        sendImage: true,
        listMemes: true,
        sendMeme: true,
        saveMeme: true,
        fetchMeme: true
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: true,      // 沉睡前强制观察窗口开关：防止 AI 聊两句就潜水
        preSleepWaitMs: 180000,          // 缺失兜底：config.socialV2.wake.preSleepWaitMs 未配置时的默认值；实际生效值以 config.json 为准（当前 90 秒）
        // ── 驻留回合（2026-10-29）──────────────────────────────────────────
        // 一次唤醒不再等于「回一句就收尾」，而是一段可以连续收发的小驻留：
        // 期间看到新消息就回，直到「没人说话」或「本轮消息量到阈值」才收尾沉睡。
        // 为什么必须这样：群聊每分钟 15~25 条，而一轮「读→想→回→收尾」实测 100 秒左右，
        // 每轮结束再重新排队唤醒，永远落后于实时话题（实测水位落后 226 条，
        // 唤醒快照只能内联最旧的 30 条，于是它一直在回三分钟前的话题）。
        resident: {
          enabled: true,
          // 2026-10-31 老大定的口径：一次唤醒有明确的四维预算，满足任意一条就收尾，
          // 不再把「安静观察满窗口」当唯一出路（热群里它永远凑不满 → 回合没终点 → 任务堆积）。
          // 值给得宽松，所以不会出现「回两三条就被迫下班」；0/负数 = 不限（可逐条关掉）。
          // 2026-10-31 再调高：群里说话多（实测 15~25 条/分钟），上限太小会频繁收尾重唤醒，
          // 每唤醒一次就是一次全量上下文注入（prompt 4800 字 + 快照 9000 字）。老大要求
          // 「尽量减少注入次数」→ 让一轮待得更久、看更多，主要靠时长与安静窗口收尾，
          // 条数只作为兜底，不再当主要出口。
          maxSent: 20,       // 本轮最多回 20 条（0 = 不限）
          maxIncoming: 150,  // 本轮最多收 150 条消息（0 = 不限）
          maxMs: 900000,     // 本轮最多持续 15 分钟（0 = 不限）
          hardMaxMs: 2400000,// 兜底 40 分钟：防孤儿回合，必须小于 turnHardLimitMs；0 = 关
          idleMs: 45000      // 安静超过这么久算「没人说话」，进入沉睡前观察
        },
        recommendedDefaultInfinite: true, // 默认下一次唤醒是否无限期（true=永久潜水等条件；false=有限时长）
        sleepMinMs: 60000,
        sleepMaxMs: 0,
        recommendedSleepMinMs: 300000,
        recommendedSleepMaxMs: 7200000,
        recommendedProbability: 0.05,
        recommendedKeywords: ['小鲸鱼', 'DeepSeek', 'deepseek', 'DS', 'D老师', 'd老师', 'D指导', 'd指导', 'D师傅', 'd师傅', '深度求索', '大肥鱼', '鲸鱼', 'DeepSeek V3', 'DeepSeek R1', 'R1'],
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: true,
        recommendedPoke: true,
        recommendedHint: '如果你要潜水，先完成一次沉睡前观察：3 分钟内没人说话就可以准备沉睡；若期间有人发新消息，先看一眼，判断不需要你参与可直接沉睡，若参与了则下次想睡需再等观察窗口。潜水时长推荐 5~120 分钟，普通消息概率 0.05；@/名字/关键词/提问唤醒建议保持开启。',
        batchWindowMs: 8000,
        maxWakePerMinute: 1,
        maxWakePerHour: 12,
        // 繁忙期间暂存的消息唤醒最多保留这么久。超过就不再补发：那批未读要么已经在
        // 后续回合里被处理，要么早已过时；把半小时前的唤醒翻出来重放，只会让模型
        // 对着旧上下文反复说同一句话（2026-10-29 群聊复读的直接成因之一）。
        pendingWakeTtlMs: 10 * 60 * 1000,
        noActionLimit: 3,
        maxWakeConfigReminders: 2
      },
      send: {
        burstEnabled: true,
        // 0 = 不限制条数（2026-11-16 改口径：条数交给模型按内容判断，靠间隔保证真实感）。
        burstMaxMessages: 0,
        burstIntervalMinMs: 1000,
        burstIntervalMaxMs: 3000,
        longGapProbability: 0.2,
        longGapMinMs: 5000,
        longGapMaxMs: 10000,
        maxSendPerMinute: 8,
        maxSendPerHour: 60,
        maxMessageChars: 500,
        maxGapMs: 10000,
        gapBaseMs: 800,
        gapPerCharMs: 20,
        // 复读闸门：同一个会话里连续把同一句话原样发第二遍就拦下（详见 repeat-guard.js 文件头）。
        // 数值含义：
        //   window    只跟最近这么多条自己的发言比；
        //   minChars  归一化后短于此长度不判复读——「嗯/好/确实」这类短附和本来就常态重复，
        //             拦它们比放任整句复读更烦人；
        //   maxRejectPerTurn 本轮最多提醒几次，超过后提示语变成「别再试了」；
        //   maxAgeMs      只跟这么久以内说过的比。没有这条，冷清时段里 recentMessages
        //                可能横跨好几天，「早」「我来了」这类每天都会说的寒暄会被误判成复读。
        repeatGuard: {
          enabled: true,
          window: 6,
          minChars: 4,
          maxRejectPerTurn: 2,
          maxAgeMs: 30 * 60 * 1000,
          // 2026-12-05 两道新闸的默认值放这里（不是只放 config.json）：
          // 控制台保存「二代仿真配置」时会整块重写 socialV2.send（`merged.send = {...current.send, ...body.send}`
          // in bridge.js 的 /api/socialV2/config），config.json 里手加的未知键会被吃掉。
          // 默认值写在代码里，每份 cfg 从启动起就带着它们，控制台写回才抄得过去。
          beatRepeat: { enabled: true, window: 20, minShared: 2, maxBeat: 2, minChars: 6 },
          staleTurn: { enabled: true, minTurnSent: 3, windowMs: 300000, minIncomingChars: 6 }
        },
        recommendedHint: '普通闲聊建议一次 1~3 条，条间 1~3 秒；讲故事/回忆可以 5~10 秒间隔；不要连续刷屏。'
      },
      wait: {
        defaultMs: 30000,
        minMs: 5000,
        maxMs: 600000,
        defaultQuietMs: 8000,
        minQuietAfterNewMs: 10000   // 收到新消息后至少再等这么久（默认 10 秒），防止抢话
      },
      sticker: {
        enabled: true,             // 表情包体系总开关
        syncTtlMs: 60000,          // QQ 收藏表情刷新缓存 TTL（毫秒）
        maxListCount: 100,         // qq_list_stickers 单次最大返回数
        includeInPrompt: true,     // 是否在 qq_get_prompt / 唤醒提示里附带表情摘要与策略
        promptMaxStickers: 8,      // 提示里最多列出的常用表情数
        collect: {
          enabled: true,           // AI 收藏他人表情总开关
          maxPerMinute: 2,         // 每分钟最多收藏次数
          maxPerHour: 10,          // 每小时最多收藏次数
          maxRemarkChars: 20       // 收藏时备注最大长度
        }
      },
      memes: {
        enabled: true,             // 本地表情库总开关（assets/memes）
        maxBytes: 8388608,         // 单张上限，超过不允许发送（QQ/OneBot 侧实际限制更严）
        includeInPrompt: true,     // 是否在提示里附带「可用表情分类」摘要
        promptMaxCategories: 16,   // 提示里最多列出的分类数
        listLimit: 30              // qq_list_memes 默认返回条数
      },
      // 好恶与表情审美（2026-10-27）：她自己的口味账本 + 造表情的风格来源。
      // 与 affinity 分工：affinity 记「人」，taste 记「东西」。
      taste: {
        enabled: true,
        maxThings: 240,
        thingMaxChars: 20,
        whyMaxChars: 60,
        likeThreshold: 0.35,
        hateThreshold: -0.35,
        promptMaxLikes: 6,
        promptMaxHates: 4,
        decayPerDay: 0.02,
        minStrength: 0.15,
        styleMaxChars: 300,
        promptMaxStyleChars: 160,
        maxMemeRatings: 300,
        // 自己造表情（qq_make_meme）：它与 qq_generate_image 共用同一套限频，
        // 这里只管"造出来要不要自动入库"和单日上限。
        create: {
          enabled: true,
          maxPerDay: 12,        // 造表情比画图更克制：库里堆满 AI 图会很脏
          autoSave: true        // 造完默认收进表情库（不然"创造"没有累积）
        }
      },
      proactive: {
        enabled: true,
        checkIntervalMinMs: 30 * 60 * 1000,
        checkIntervalMaxMs: 90 * 60 * 1000,
        idleThresholdMs: 15 * 60 * 1000,
        probability: 0.3
      },
      feedback: {
        maxLength: 500,
        notifyOwnerOnError: false
      },
      context: {
        recentLimit: 100,
        unreadLimit: 30,
        contextWindow: 20,
        inlineWakeMessages: true,
        wakeMessageLimit: 12,
        wakeRecentLimit: 4,
        wakeMaxChars: 6000
      },
      // 操作者在控制台为单个会话预写的「初始提示词」的字数上限（只在首次唤醒时注入一次）。
      // 它不是安全边界，只是防止误粘贴一篇长文把首次唤醒的 prompt 撑爆。
      initialPromptMaxChars: 2000,
      // 图片/表情（含动图）的数量与体积上限。QQ 的动图表情常见 1~4MB，
      // 旧的 4MB 单条总上限会误伤；这里默认 8MB，仍受 DSH 的 20MB/64MP 限制约束。
      media: {
        maxBytes: 8 * 1024 * 1024,
        maxPixels: 64_000_000,
        maxCount: 5
      },
      ...(file.socialV2 ?? {})
    }
  };

  // socialV2.tools 需要与默认值深度合并：旧 config.json 若缺少新增工具开关，
  // 不能因为外层 spread 覆盖而丢失默认开关。
  cfg.socialV2.tools = {
    getPrompt: true,
    getUnread: true,
    getRecent: true,
    socialState: true,
    sendGroup: true,
    sendPrivate: true,
    reply: true,
    sendBurst: true,
    sendMessage: true,
    waitMessages: true,
    feedback: true,
    getMyRecent: true,
    getMessageDetail: true,
    getActiveMembers: true,
    setWakeConfig: true,
    markRead: true,
    memory: true,
    recall: true,
    digest: true,
    library: true,
    slangQuery: true,
    slangSubmit: true,
    getImages: true,
    getForwardMsg: true,
    sendPoke: true,
    listStickers: true,
    getStickerImage: true,
    sendSticker: true,
    setStickerRemark: false,
    stickerNote: true,
    collectSticker: true,
    getSelfImage: true,
    sendVoice: false,
    generateImage: true,
    sendImage: true,
    listMemes: true,
    sendMeme: true,
    saveMeme: true,
    fetchMeme: true,
    // 好恶与自造表情（2026-10-27）
    taste: true,
    memeTaste: true,
    makeMeme: true,
    ...(cfg.socialV2.tools ?? {})
  };

  // socialV2.voice：语音发送（把准备好的音频文件当 QQ 语音发出去）。
  // dir 为相对仓库根目录的语音库路径；AI 的 qq_send_voice 默认只能从这个目录取文件，
  // 绝对路径需要显式开 allowAbsolutePath（默认关，避免 prompt injection 读到任意本地文件）。
  //
  // 默认**关闭**（enabled/sendVoice 均为 false）：语音是"开口说话"的强表达，且需要你先准备好
  // 语音库内容。没放音频就让 AI 发语音只会得到一串错误。把音频放进 audio/ 后，
  // 在控制台「二代仿真 → 语音库与语音发送」里打开开关即可。
  cfg.socialV2.voice = {
    enabled: false,
    dir: 'audio',
    maxSeconds: 300,
    maxBytes: 20 * 1024 * 1024,
    maxPerMinute: 2,
    maxPerHour: 10,
    allowAbsolutePath: false,
    // 音量：默认倍数（1 = 原样）+ 智能音量档位 + ffmpeg 位置（空 = 走 PATH）。
    // SnowLuma 的 record 段没有增益字段，所以音量必须在本地先调好再发。
    defaultVolume: 1,
    loudness: 'normal',
    ffmpegPath: '',
    autoReadback: true,
    ...(cfg.socialV2?.voice ?? {})
  };

  // socialV2.sticker.collect 也需要深度合并，避免旧配置缺失 collect 子项时丢默认值。
  cfg.socialV2.sticker = {
    enabled: true,
    syncTtlMs: 60000,
    maxListCount: 100,
    includeInPrompt: true,
    promptMaxStickers: 8,
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    },
    ...(cfg.socialV2?.sticker ?? {}),
    // eslint-disable-next-line no-dupe-keys
    // 原样保留：第二份 collect 覆盖第一份（内容一致），删任一份都可能改变未来默认值语义
    // eslint-disable-next-line no-dupe-keys
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    }
  };

  // socialV2.media：图片/表情的数量与体积上限。旧配置没有这一段，必须深度合并出默认值，
  // 否则 `{...defaults, ...file.socialV2}` 里缺失的 media 会取到 undefined（等于无上限判断）。
  cfg.socialV2.media = {
    maxBytes: 8 * 1024 * 1024,
    maxPixels: 64_000_000,
    maxCount: 5,
    ...((cfg.socialV2?.media && typeof cfg.socialV2.media === 'object' && !Array.isArray(cfg.socialV2.media)) ? cfg.socialV2.media : {})
  };

  // socialV2.memes：本地表情库（assets/memes）。旧配置没有这一段，同样要深度合并出默认值，
  // 否则 maxBytes 取到 undefined 会让超限校验形同虚设。
  cfg.socialV2.memes = {
    enabled: true,
    maxBytes: 8388608,
    includeInPrompt: true,
    promptMaxCategories: 16,
    promptSampleCount: 12, // 提示里点名多少张具体表情（给 memeId，省掉一次 qq_list_memes）；0 = 不点名
    listLimit: 30,
    ...((cfg.socialV2?.memes && typeof cfg.socialV2.memes === 'object' && !Array.isArray(cfg.socialV2.memes)) ? cfg.socialV2.memes : {})
  };

  // 口语感 / 好玩提醒：每次唤醒都注入的短段（见 buildWakePromptV2 的 witLine）。
  // 单独开一档而不是揉进角色卡，是因为角色卡要靠 qq_get_prompt 才进上下文，
  // 长会话里会被稀释；这段保证「每一轮都记得用脑子说话，而不是背词」。
  cfg.socialV2.wit = {
    enabled: true,
    hint: '【别像模板】你的词是自己攒的，不是从网上捡的：那种单字感叹、谐音梗、突然火起来的流行语，你不跟——学了也像在模仿别人。好玩靠反应：把对方的话按字面当真、对小事一本正经、歪理说得有逻辑。一次只来一下，不解释，不自己捧场。对方正经办事你也正经。',
    ...((cfg.socialV2?.wit && typeof cfg.socialV2.wit === 'object' && !Array.isArray(cfg.socialV2.wit)) ? cfg.socialV2.wit : {})
  };

  // socialV2.initialPromptMaxChars：会话「初始提示词」的字数上限。config.json 是用户可编辑的，
  // 手工写进字符串/负数/超大值时要收敛到安全区间，否则要么保存接口永远报"过长"，要么等于没上限。
  {
    const raw = Number(cfg.socialV2?.initialPromptMaxChars);
    cfg.socialV2.initialPromptMaxChars = Number.isFinite(raw) && raw > 0
      ? Math.min(8000, Math.max(100, Math.round(raw)))
      : 2000;
  }

  // DSH 0.1.7 起 launch token 是**每进程现生成的 32 字节随机数，只存在内存里**，
  // 不落盘、不可推导；只有启动器把 `dsh web` 的 stdout 重定向到文件时才能从日志读到。
  // 所以这里发现的 token 只是兜底，主路径是客户端用 ~/.dsh 里持久化的签名密钥
  // 离线铸造会话 Cookie（见 dsh-client 的 mintBrowserSessionCookie）。
  // authTokenExplicit 记录「token 是用户填的还是这里猜的」，客户端据此排优先级。
  cfg.dsh.authTokenExplicit = Boolean(cfg.dsh.authToken);
  if (!cfg.dsh.authToken) cfg.dsh.authToken = discoverDshLaunchToken();

  // 思考强度可能被手工改成非法值（config.json 是用户可编辑的）。DeepSeek 适配器对非法值
  // 会硬拒绝，若直接透传会让每个会话的 selectModel 每次都失败；这里统一规范化并告警。
  try {
    cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);
  } catch (error) {
    log(`⚠️ config.json 的 dsh.reasoningEffort「${cfg.dsh.reasoningEffort}」非法，已回退 ${REASONING_EFFORT_DEFAULT}（${error?.message ?? error}）`);
    cfg.dsh.reasoningEffort = REASONING_EFFORT_DEFAULT;
  }

  // 人格卡注入上限（字符）。历史硬编码 6000，现在可配：每条约 4~6k token 的成本护栏。
  cfg.role = { maxInjectChars: ROLE_INJECT_MAX_CHARS_DEFAULT, ...(file.role ?? {}) };
  deps.roleInjectMaxChars = applyRoleInjectLimit(cfg.role.maxInjectChars);
  if (deps.roleInjectMaxChars !== cfg.role.maxInjectChars) {
    log(`人格注入上限已按范围校正为 ${deps.roleInjectMaxChars} 字符（配置值 ${cfg.role.maxInjectChars}，允许 1000~20000）`);
  }

  // 顶层 experience / constitution 段（2026-10-30 补漏）。
  // 症状：config.json 把 experience.maxItems 从 200 改成 600，重启后 memory-stats 仍报 200 ——
  // 因为 loadConfig 的对象字面量里从来没这两个键，resolveExperienceConfig(cfg) 拿到 undefined，
  // 一路落到代码里的默认值。**配置写多少都不生效**，比写错更难发现（没有任何报错）。
  // 这里按 cfg.role 的既有写法补上浅合并；键缺失时等价于空对象，行为与以前一致。
  cfg.experience = { ...(file.experience ?? {}) };
  cfg.constitution = { ...(file.constitution ?? {}) };

  // 会话相关配置段（2026-11-05 补漏，和上面 experience / constitution 是**同一个坑**）：
  // config.json 里写了、loadConfig 不搬，运行时就是 undefined → 配置写多少都不生效，
  // 而且完全没有任何报错。
  //   · sessionTitles    ：手动指定会话标题。原来是「私聊永远顶着【当前时间】标题」的
  //                        另一半原因 —— 就算配了也不会生效（实测配置里是 {}）。
  //   · sessionSweep     ：旧会话清扫开关/频率。注释写着「enabled=false 可一键关停」，
  //                        实际上关不掉，因为 cfg.sessionSweep 是 undefined。
  //   · sessionRetention ：被换掉的私聊会话归档策略（2026-11-05 新增）。
  //   · compactionGuard  ：到 DSH 压缩触发点前先换本子（2026-11-05 新增）。
  cfg.sessionTitles = { ...(file.sessionTitles ?? {}) };
  cfg.sessionSweep = { ...(file.sessionSweep ?? {}) };
  cfg.sessionRetention = { ...(file.sessionRetention ?? {}) };
  cfg.compactionGuard = { ...(file.compactionGuard ?? {}) };

  // 2026-12-23：config.json 里写了、但上面白名单没抄进 cfg 的顶层键，必须让人看见。
  // 现场：identity.limits 手写进 config.json 后，放行日志一直是「1/6」——因为这一段
  // 在这一步被静默吃掉，代码回退到内置默认值。以后任何"我明明改了配置"都能一眼看到。
  // 2026-12-23 晚：这条每调一次 loadConfig 就打一遍，实测 6 小时 78 行（约每 20 秒一行），
  // 把 bridge.log 刷满、也让「空闲窗口」永远等不到（restart-dsh-when-idle 判不出空闲）。
  // 改成每个进程只打一次：该看见的信息还在，噪音归零。
  try {
    const missing = Object.keys(file).filter((k) => !k.startsWith('_') && !Object.prototype.hasOwnProperty.call(cfg, k));
    // 只报「这次新冒出来的」缺键；报过的进 Set，不再重复（每个进程仍不会刷屏）。
    const fresh = missing.filter((k) => !warnedMissingKeys.has(k));
    for (const k of fresh) warnedMissingKeys.add(k);
    if (fresh.length) {
      log(`⚠️ config.json 这些顶层键没进运行时（loadConfig 白名单里没抄）：${fresh.join('、')}——改了也不会生效`);
    }
  } catch { /* 自检失败不影响配置加载 */ }

  return cfg;

  }

  return loadConfig;
}
