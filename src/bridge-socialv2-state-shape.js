// 从磁盘上的原始 JSON 构建单个会话的 socialV2 状态对象。
//
// 2026-12-15 第 71 刀从 loadSocialV2State 里整段搬出（175 行对象字面量），逻辑零改动：
// 每个字段的清洗规则、上下限、白名单原样保留，一行注释都没删。
//
// 为什么这一段值得单独成模块：
//   它是「脏数据防线」的全部——状态文件被手改坏、被旧版本写成别的形状、原型键
//   被塞进来，全靠这里的逐字段校验挡住。以前它埋在 275 行的 try 里，
//   任何一个字段的清洗规则都没法单独测；现在给个 val 就能断言输出。
//
// 字段的清洗套路只有几种，但**不能合并成通用卫兵**：
//   字符串要 slice 上限、数字要 Number() || 0、集合要 filter+slice(-N)、
//   嵌套对象要「形状不对就当 null」而不是「补默认值在」——补默认值会让
//   「字段本来没有」和「字段有但坏了」变成同一件事，之后就查不出来了。
//
// 只做纯构造，不碰磁盘、不碰 socialV2、不排定时器。副作用留给调用方。

export function createConversationStateBuilder({
  defaultWakeConfigV2,
  pickWakeTriggersV2,
  normalizeImpressionMap,
  FOOD_CFG,
  log
}) {
  /**
   * @param {object} val 磁盘上的原始会话对象（可能来自旧版本或已被手改坏）
   * @param {string} agentToken 调用方已裁定好的 token（去重、补发都在外面做）
   * @returns {object} 可放进 socialV2.conversations 的 st
   */
  return function buildConversationState(val, agentToken) {
    const defaultWc = defaultWakeConfigV2();
    return {
      wakeConfig: {
        ...defaultWc,
        ...(val.wakeConfig ?? {}),
        // 加载时也按已知字段过滤：旧状态文件里可能残留任意键（见 WAKE_TRIGGER_KEYS）。
        triggers: pickWakeTriggersV2((val.wakeConfig?.triggers) ?? {}, defaultWc.triggers)
      },
      recentMessages: Array.isArray(val.recentMessages) ? val.recentMessages : [],
      unread: Array.isArray(val.unread) ? val.unread : [],
      lastWakeReason: String(val.lastWakeReason ?? ''),
      lastAiReplyAt: Number(val.lastAiReplyAt) || 0,
      lastActionAt: Number(val.lastActionAt) || 0,
      agentToken,
      bootstrapSent: !!val.bootstrapSent,
      wakeTimes: Array.isArray(val.wakeTimes) ? val.wakeTimes : [],
      sendTimes: Array.isArray(val.sendTimes) ? val.sendTimes : [],
      stickerCollectTimes: Array.isArray(val.stickerCollectTimes) ? val.stickerCollectTimes : [],
      // 自己刚发出的原话（2026-12-05 起落盘）：它已从「判重缓冲」升级成
      // 「生成前预防」的唯一数据源（见 buildSelfSaidNudge）。不落盘的后果是
      // 桥接一重启账本就空 → 重启后头几句正对着她最容易重复的那个话题，
      // 却拿不到「我十分钟前刚说过什么」。只留最近 20 条、只看 10 分钟窗口。
      recentSelfSent: Array.isArray(val.recentSelfSent)
        ? val.recentSelfSent
            .filter((x) => x && String(x.text ?? '').trim())
            .slice(-20)
            .map((x) => ({ text: String(x.text ?? '').slice(0, 200), time: Number(x.time) || 0 }))
        : [],
      // 回合交付回执（2026-12-10）：与保存白名单对称，重启后恢复已读水位收据。
      replyReceipt: (val.replyReceipt && typeof val.replyReceipt === 'object' && Number.isFinite(Number(val.replyReceipt.seq)))
        ? { seq: Number(val.replyReceipt.seq), at: Number(val.replyReceipt.at) || 0 }
        : null,
      // 撤回/表情额度账本（2026-12-24）：和保存白名单对称，否则重启后限额归零。
      // 2026-12-26：先 slice 再 map——只留最近 100/200 个，没必要把整个数组全转一遍数字。
      recallTimes: Array.isArray(val.recallTimes) ? val.recallTimes.slice(-100).map((n) => Number(n) || 0) : [],
      reactTimes: Array.isArray(val.reactTimes) ? val.reactTimes.slice(-200).map((n) => Number(n) || 0) : [],
      pendingWakeTimer: null,
      sleepTimer: null,
      replyCheckTimer: null,
      proactiveTimer: null,
      lastIncomingAt: Number(val.lastIncomingAt) || 0,
      mute: (val.mute && typeof val.mute === 'object' && Number.isFinite(Number(val.mute.checkedAt)))
        ? {
            until: Number(val.mute.until) || 0,
            scope: String(val.mute.scope || ''),
            groupName: String(val.mute.groupName || ''),
            checkedAt: Number(val.mute.checkedAt) || 0
          }
        : null,
      preSleepWaitSatisfiedAt: Number(val.preSleepWaitSatisfiedAt) || 0,
      preSleepWaitObservedAt: Number(val.preSleepWaitObservedAt) || 0,
      preSleepWaitAccumMs: Number(val.preSleepWaitAccumMs) || 0,
      lastUnreadSeq: Number(val.lastUnreadSeq) || 0,
      lastReadThroughSeq: Number.isSafeInteger(val.lastReadThroughSeq) && val.lastReadThroughSeq >= 0
        ? Math.min(val.lastReadThroughSeq, Number(val.lastUnreadSeq) || 0) : 0,
      // 「醒来说话」账本：只认结构合法的旧值，其余当没有（避免脏数据把闸门锁死）。
      wakeTurn: (val.wakeTurn && typeof val.wakeTurn === 'object' && Number.isFinite(Number(val.wakeTurn.at)))
        ? {
            at: Number(val.wakeTurn.at),
            reason: String(val.wakeTurn.reason || ''),
            hadUnread: val.wakeTurn.hadUnread === true,
            sent: Math.max(0, Math.round(Number(val.wakeTurn.sent) || 0)),
            incoming: Math.max(0, Math.round(Number(val.wakeTurn.incoming) || 0)),
            gateWarned: val.wakeTurn.gateWarned === true
          }
        : null,
      // modelSeenSeqs 必须随状态落盘再读回（见 saveSocialV2State 的注释）：
      // 丢了会让重启后的 readThroughSeqV2 塌回 lastReadThroughSeq，使重启前
      // 拿到的 readThroughSeq 在 mark_read 时被「超出水位」拒掉。
      modelSeenSeqs: new Set(Array.isArray(val.modelSeenSeqs) ? val.modelSeenSeqs.filter((s) => Number.isSafeInteger(s) && s > 0) : []),
      // 讨饭账本：`begTimes` 是讨饭时间戳（用于冷却与每日次数），`begLicense` 是
      // 「额度耗尽时允许说一句话」的临时通行证。必须持久化——否则重启后冷却清零，
      // 会连讨三四次；许可丢失则讨饭这一轮说完话后又被判成没讨过。
      begTimes: (Array.isArray(val.begTimes) ? val.begTimes : [])
        .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > 0).slice(-30),
      begLicense: (val.begLicense && typeof val.begLicense === 'object' && Number.isFinite(Number(val.begLicense.at)))
        ? {
            at: Number(val.begLicense.at),
            used: Math.max(0, Math.round(Number(val.begLicense.used) || 0)),
            ttlMs: Math.max(1000, Number(val.begLicense.ttlMs) || FOOD_CFG.begLicenseTtlMs),
            consumedAt: Number(val.begLicense.consumedAt) || 0,
            logged: val.begLicense.logged === true
          }
        : null,
      // 道谢许可（红包道谢专用，不占讨饭计数）：同样必须持久化——
      // 唤醒放行了、桥接在她说出话之前重启，许可丢了就等于"叫她起来又捂住嘴"。
      feedLicense: (val.feedLicense && typeof val.feedLicense === 'object' && Number.isFinite(Number(val.feedLicense.at)))
        ? {
            at: Number(val.feedLicense.at),
            used: Math.max(0, Math.round(Number(val.feedLicense.used) || 0)),
            ttlMs: Math.max(1000, Number(val.feedLicense.ttlMs) || FOOD_CFG.feedLicenseTtlMs),
            consumedAt: Number(val.feedLicense.consumedAt) || 0
          }
        : null,
      // 红包去重：同一条红包消息可能被重复投递（重连补发），重复记账等于白送额度。
      fedRedPacketIds: (Array.isArray(val.fedRedPacketIds) ? val.fedRedPacketIds : [])
        .map((v) => String(v)).filter(Boolean).slice(-100),
      activeTopics: Array.isArray(val.activeTopics) ? val.activeTopics : [],
      pendingThoughts: Array.isArray(val.pendingThoughts) ? val.pendingThoughts : [],
      memberImpressions: (() => {
        // C10 平滑迁移：旧串 traits → { text, evidence, at, conf }，形状清洗也在模块里。
        const { map, migrated } = normalizeImpressionMap(val.memberImpressions);
        if (migrated) log(`[印象] 迁移 ${migrated} 条旧格式 → 带证据结构（conf=3，内容不变）`);
        return map;
      })(),
      // 长期档案：加载时同样做形状清洗，别把损坏的 JSON / 原型键塞进提示词。
      profile: (() => {
        const raw = (val.profile && typeof val.profile === 'object' && !Array.isArray(val.profile)) ? val.profile : null;
        if (!raw) return {};
        const clean = {};
        for (const k of ['name', 'nickname', 'birthday', 'address']) {
          if (typeof raw[k] === 'string' && raw[k].trim()) clean[k] = raw[k].trim().slice(0, 200);
        }
        for (const k of ['likes', 'dislikes', 'facts']) {
          if (Array.isArray(raw[k])) clean[k] = raw[k].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 200)).slice(-20);
        }
        if (Number.isFinite(Number(raw.updatedAt))) clean.updatedAt = Number(raw.updatedAt);
        return clean;
      })(),
      // 2026-11-04 补：换新会话前的交接尾巴（详见 saveSocialV2State 里的注释）。
      // 保存白名单漏了它，加载也漏了它 —— 两头都丢，等于这个字段从来没存在过。
      // 校验一下形状，别把损坏的 JSON 塞进提示词。
      carryOver: (val.carryOver && typeof val.carryOver === 'object' && typeof val.carryOver.text === 'string')
        ? {
            at: Number(val.carryOver.at) || 0,
            count: Math.max(0, Math.round(Number(val.carryOver.count) || 0)),
            text: String(val.carryOver.text).slice(0, 8000),
            scope: val.carryOver.scope === 'private' ? 'private' : 'group',
            injected: Math.max(0, Math.round(Number(val.carryOver.injected) || 0))
          }
        : null,
      // 恒定段去重状态（2026-11-13）：hash 是「最近的我/记忆·三层/长期记忆库」
      // 三段拼起来的内容指纹，round 是连续沿用的轮数，dirty 表示期间发生过压缩。
      // 必须落盘 —— 只放内存的话，桥接一重启 hash 就没了，下一轮又当"没见过"
      // 重发一次全量；而 round 归零会让 STABLE_MAX_ROUNDS 的定期刷新永远不到期。
      stableInject: (val.stableInject && typeof val.stableInject === 'object' && typeof val.stableInject.hash === 'string')
        ? {
            hash: String(val.stableInject.hash).slice(0, 40),
            round: Math.max(0, Math.round(Number(val.stableInject.round) || 0)),
            dirty: val.stableInject.dirty === true
          }
        : null,
      // 增量记忆注入水位（2026-11-17）：seen 是「已经给过她的窗口条目」指纹，
      // 只在内容真变了时才重发的依据。和 stableInject 一样必须落盘 ——
      // 只放内存的话，桥接一重启就当成"没见过"，下一轮又把 12 条原文全量重发。
      injectMemo: (val.injectMemo && typeof val.injectMemo === 'object')
        ? {
            seen: Array.isArray(val.injectMemo.seen)
              ? val.injectMemo.seen.map((s) => String(s).slice(0, 120)).slice(-240)
              : [],
            round: Math.max(0, Math.round(Number(val.injectMemo.round) || 0)),
            summarySig: String(val.injectMemo.summarySig || '').slice(0, 40),
            ourSig: String(val.injectMemo.ourSig || '').slice(0, 40),
            dirty: val.injectMemo.dirty === true,
            at: Number(val.injectMemo.at) || 0
          }
        : null,
      presetBootAt: Number(val.presetBootAt) || 0,
      // 亲密度平滑状态（2026-11-16）：不读回来的话，重启后每次巡检都从目标分重新起算，
      // 「涨 ≤1.5/时、跌 ≤0.8/时」的慢速推进等于没生效，变动流水也永远只有 baseline。
      intimacyState: (() => {
        const s = val.intimacyState;
        if (!s || typeof s !== 'object' || !Number.isFinite(Number(s.score))) return null;
        const score = Math.max(0, Math.min(100, Math.round(Number(s.score) * 10) / 10));
        const target = Number.isFinite(Number(s.target))
          ? Math.max(0, Math.min(100, Math.round(Number(s.target) * 10) / 10))
          : score;
        return { score, target, at: Number(s.at) || 0 };
      })(),
      // 主动开口的回应账本（2026-11-20）：连续没人接的次数必须跨重启累计，
      // 否则一重启就清零，「连续没回应就收敛」这条等于没做（同 carryOver 的教训）。
      lastProactiveAt: Number(val.lastProactiveAt) || 0,
      proactiveUnanswered: Math.max(0, Math.min(10, Math.round(Number(val.proactiveUnanswered) || 0))),
      proactiveAwaitingSince: Number(val.proactiveAwaitingSince) || 0,
      // 看图时刻（2026-11-24）：保存侧已加白名单，这里必须同步读回来，
      // 否则自检的「加载时文件里有、构造出的 st 没有」半边会接着报。
      lastVisionWokeAt: Number(val.lastVisionWokeAt) || 0,
      studyCount: Number(val.studyCount) || 0,
      studyDay: String(val.studyDay || '')
    };
  };
}