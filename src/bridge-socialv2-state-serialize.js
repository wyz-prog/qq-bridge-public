// 把内存里的 single-conversation socialV2 状态序列化成落盘对象。
//
// 2026-12-15 第 72 刀从 saveSocialV2State 里整段搬出（91 行对象字面量），逻辑零改动。
//
// **这是一个显式字段白名单**，不在名单里的字段保存时直接消失。
// 本项目为此付过至少五次学费，每次都在下面某个字段的注释里留了案发现场：
//   carryOver    → 「自动新建会话后失忆好多」的真正根因，交接记忆从来没落过盘
//   stableInject → 去重 hash 不落盘，每次重启都全量重发一遍，机制等于白做
//   injectMemo   → 同上，重启后把 12 条原文全量重发
//   intimacyState→ 每次保存都被抹掉，慢速推进永远从 target 重新起算
//   replyReceipt → 重启后回执消失，补投去重退化
//
// 所以这个文件有一条硬规矩：**加载侧（bridge-socialv2-state-shape.js）能读回的字段，
// 这里必须写出去**。两边不同步 = 数据静默丢失，而且不会报错、不会崩，
// 只是某天你发现「她怎么又失忆了」。scripts/test-socialv2-state-shape.mjs 里有一条
// 对称性断言就是钉这个的。
//
// 只做纯序列化：不读磁盘、不写磁盘、不碰 socialV2。

export function createConversationStateSerializer() {
  /**
   * @param {object} st 内存里的会话状态
   * @param {Iterable<string>} forwardIds 本会话见过的 forward id（调用方从 seenForwardIds 取好）
   * @returns {object} 可直接 JSON 化的对象
   */
  return function serializeConversationState(st, forwardIds) {
    return {
      wakeConfig: st.wakeConfig,
      recentMessages: st.recentMessages.slice(-200),
      unread: st.unread.slice(-100),
      lastWakeReason: st.lastWakeReason,
      lastAiReplyAt: st.lastAiReplyAt,
      lastActionAt: st.lastActionAt,
      agentToken: st.agentToken,
      bootstrapSent: st.bootstrapSent,
      wakeTimes: st.wakeTimes.slice(-200),
      sendTimes: st.sendTimes.slice(-500),
      stickerCollectTimes: Array.isArray(st.stickerCollectTimes) ? st.stickerCollectTimes.slice(-500) : [],
      lastIncomingAt: st.lastIncomingAt || 0,
      // 群禁言结论（到期时间/范围/查询时刻）：落盘是为了重启后第一轮就说得清
      // "你还在禁言到几点"，而不是重新撞一次 result=120 才知道。
      mute: st.mute && typeof st.mute === 'object' ? st.mute : null,
      preSleepWaitSatisfiedAt: st.preSleepWaitSatisfiedAt || 0,
      preSleepWaitObservedAt: st.preSleepWaitObservedAt || 0,
      preSleepWaitAccumMs: st.preSleepWaitAccumMs || 0,
      lastUnreadSeq: st.lastUnreadSeq || 0,
      lastReadThroughSeq: st.lastReadThroughSeq || 0,
      // 「模型已展示过的消息 seq 集合」：readThroughSeqV2 靠它把水位从
      // lastReadThroughSeq 推到模型实际看到的位置。它是 Set，JSON 默认会丢，
      // 丢了重启后水位会塌回 lastReadThroughSeq —— 于是 agent 拿着重启前拿到的
      // readThroughSeq 来 mark_read 会被「超出水位」拒掉（2026-10-29 重启桥接后复现）。
      // 所以必须显式序列化成数组落盘。
      modelSeenSeqs: st.modelSeenSeqs instanceof Set ? Array.from(st.modelSeenSeqs) : [],
      // 「醒来说话」账本：本轮唤醒理由 / 醒来时有无未读 / 已经说了几句。
      // 落盘是为了重启后仍能核对行为，也让控制台/日志之外多一处证据。
      wakeTurn: st.wakeTurn && typeof st.wakeTurn === 'object' ? st.wakeTurn : null,
      // 讨饭账本：冷却与次数、以及「允许说一句」的临时通行证。
      begTimes: Array.isArray(st.begTimes) ? st.begTimes.slice(-30) : [],
      begLicense: st.begLicense && typeof st.begLicense === 'object' ? st.begLicense : null,
      feedLicense: st.feedLicense && typeof st.feedLicense === 'object' ? st.feedLicense : null,
      fedRedPacketIds: Array.isArray(st.fedRedPacketIds) ? st.fedRedPacketIds.slice(-100) : [],
      activeTopics: Array.isArray(st.activeTopics) ? st.activeTopics.slice(-50) : [],
      pendingThoughts: Array.isArray(st.pendingThoughts) ? st.pendingThoughts.slice(-50) : [],
      memberImpressions: st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {},
      // 长期档案（2026-11-29）。理由同 carryOver：这是显式白名单，不加就"写得进内存、存不进盘"。
      profile: st.profile && typeof st.profile === 'object' ? st.profile : {},
      seenForwardIds: Array.from(forwardIds || []).slice(-1000),
      // 2026-11-04 补（老大：「自动新建会话后失忆好多」的**真正根因**）：
      // 这是显式字段白名单，以前**没有 carryOver**。
      // 于是 captureCarryOverBeforeRetire() 把尾巴写进内存 st.carryOver 之后，
      // 紧接着调用的 saveSocialV2State() 会把它整个丢掉 —— 交接记忆从来没落过盘。
      // 实测证据：昨天连续 5 次换新会话，今天 state/social-v2.json 里 5 个会话
      // 的 carryOver 全是空的；而补写脚本写完、重启桥接后又变回空。
      // 换新会话 = 直接断片，只剩一份 10-28 就没更新的关系摘要。
      carryOver: st.carryOver && typeof st.carryOver === 'object' ? st.carryOver : null,
      // 恒定段去重状态（2026-11-13）。加进白名单的理由和上面 carryOver 一模一样：
      // 这是显式字段白名单，不在名单里的字段保存时直接消失 —— 去重 hash 不落盘，
      // 每次重启都当"没见过"再全量发一遍，这套机制等于白做。
      stableInject: st.stableInject && typeof st.stableInject === 'object' ? st.stableInject : null,
      // 增量记忆注入水位（2026-11-17）：理由同 stableInject —— 不在白名单里保存即丢失。
      injectMemo: st.injectMemo && typeof st.injectMemo === 'object' ? st.injectMemo : null,
      // 本子建立在哪一刻（预设产物之后建的才有常驻规则，见 residentRulesActive）。
      presetBootAt: Number(st.presetBootAt) || 0,
      // 亲密度平滑状态（2026-11-16）：score 是缓慢逼近 target 的当前分，at 是上次推进时刻。
      // 不加进白名单的后果是每次保存都被抹掉 —— 平滑永远从 target 重新起算（等于没有慢速推进），
      // 变动流水也一条都记不出来（首轮只写 baseline、不记 delta）。
      intimacyState: st.intimacyState && typeof st.intimacyState === 'object' ? st.intimacyState : null,
      // 主动开口的回应账本（2026-11-20）。不在白名单里的后果和 carryOver 一样：
      // 内存里数得再准，一保存就被抹掉，重启后"连续没人接"永远从 0 开始。
      lastProactiveAt: Number(st.lastProactiveAt) || 0,
      proactiveUnanswered: Number(st.proactiveUnanswered) || 0,
      proactiveAwaitingSince: Number(st.proactiveAwaitingSince) || 0,
      // 上一次「真看图」是哪一刻（2026-11-24 补，启动自检一直在报这条）。
      // 不在白名单里的后果与前几条完全一样：内存里记得住、一保存就被抹掉。
      // 这个值的唯一用途是判「30 分钟内有没有新图进来」，重启后归 0 等于把
      // 半小时前的带图消息当成刚发的，于是白白多借一轮视觉档——而换档就是换
      // 模型说话，会改掉她的声音，也白烧贵档配额。量小、无害，加进来即闭环。
      lastVisionWokeAt: Number(st.lastVisionWokeAt) || 0,
      // 主动求知的当天计数（2026-12-03）：落盘是为了重启后不绕过每日上限，
      // 也消掉启动自检里 studyCount/studyDay「只在内存」的告警。
      studyCount: Number(st.studyCount) || 0,
      studyDay: String(st.studyDay || ''),
      // 自己刚发出的原话（2026-12-05）：从「判重缓冲」升级为「生成前预防」的账本，
      // 必须跨重启活着——重启后最先说的几句，正对着她最容易重复的那个话题。
      recentSelfSent: Array.isArray(st.recentSelfSent)
        ? st.recentSelfSent
            .filter((x) => x && String(x.text ?? '').trim())
            .slice(-20)
            .map((x) => ({ text: String(x.text ?? '').slice(0, 200), time: Number(x.time) || 0 }))
        : [],
      // 回合交付回执（2026-12-10）：mark_read / set_wake_config 收尾时落已读水位 seq，
      // DSH 恢复补投时据此丢弃「回执后无新未读」的旧唤醒，不整轮重放。
      // 白名单遗漏 = 重启后回执消失，补投去重退化为不误杀（安全但失效）。
      replyReceipt: st.replyReceipt && typeof st.replyReceipt === 'object'
        ? { seq: Number(st.replyReceipt.seq) || 0, at: Number(st.replyReceipt.at) || 0 }
        : null,
      // 撤回/表情回应的额度账本（2026-12-24）。线上实测：撤回成功、消息真撤掉了，可 recallTimes
      // 落盘后还是空的 —— 因为这就是白名单，没写进来的字段保存即消失。后果是「10 分钟最多 3 次」
      // 「1 小时最多 20 次」这些口子在重启/保存后归零，等于没有限额。理由同上面五处案发现场。
      recallTimes: Array.isArray(st.recallTimes) ? st.recallTimes.map((n) => Number(n) || 0).slice(-100) : [],
      reactTimes: Array.isArray(st.reactTimes) ? st.reactTimes.map((n) => Number(n) || 0).slice(-200) : []
    };
  };
}