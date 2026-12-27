// 一代仿真群友模式（reserved）的入站状态机：观望 / 活跃 / 试探 / 退场。
//
// 2026-12-15 第 68 刀从 handleIncoming 整段搬出（135 行），逻辑原样保留，只修了两处：
//
// 【修复 1】TDZ 崩溃（原文真实 bug）
//   原文在这里 `if (kind === 'private')` 分支用了 roleHint，而 `const roleHint = roleHintForTurn(key)`
//   要到本块末尾（触发成功那里）才声明 —— 同块内 const 从前置 TDZ 遮蔽外层，
//   所以「一代模式 + 私聊 + 活跃/试探」这条路径必然抛
//   ReferenceError: Cannot access 'roleHint' before initialization。
//   线上跑 reserved2（二代），一代这条路从来没被走到，所以一直没人发现。
//   搬出后 roleHint 改由调用方传入（外层 L27246 已经算过同一个值），崩溃消失。
//
// 【修复 2】重复声明
//   块末尾那句 `const roleHint = roleHintForTurn(key)` 与外层同名，删掉，直接用传入的。
//   roleHintForTurn 自身对同一 messageRef 幂等（见其注释「同一条消息里被问多次只记一轮账」），
//   所以原来那条路径虽然没有崩，但确实白算了一次；现在也省了。
//
// 返回 'handled' = 已决定（调用方 return），'pass' = 不是社交模式，交下游。

export function createSocialLegacyInbound({
  isSocialEnabled,
  appendRecentMessage,
  isImageMedia,
  fetchMediaData,
  autoRememberViewed,
  absorbPendingTopic,
  socialState,
  log,
  appendSummary,
  triggerActiveDurationExit,
  mediaHintFor,
  scheduleSocialReply,
  isDirectAddress,
  social,
  decideWake,
  WAKE_SCENES,
  wakeScoreConfig,
  pendingTopicsFor,
  createTurnGate,
  turnGates,
  formatScoreLine,
  enterActive,
  speakerLabelOf,
  DIRECTION_HINT,
  pronounHintFor,
  buildContextBlock,
  MULTI_MSG_HINT,
  SILENT_MARKER,
  deliverPrompt
}) {
  return async function handleSocialLegacyInbound(args) {
    if (!isSocialEnabled()) return 'pass';

    const { key, kind, event, cfg, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList, messageRef, roleHint } = args;

    // 同上：私聊不再退化成一个类型名，直接用对方昵称。
    const sender = event.sender?.card || event.sender?.nickname || String(event.user_id ?? '') || '对方';

    // senderQq 是「谁说的」的唯一来源：传下去才能按人记账，也才能让唤醒注入
    // 知道这一轮该用哪个人的情绪档案（缺了它，群聊里永远是整会话共用一份）。
    // 2026-12-27：末位补上 kind（场所：private / group）。原来这一格是空的，
    // 收下的每条消息都不带「从哪来」，电脑侧通知混进来以后和用户发言长得一模一样。
    appendRecentMessage(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList, messageRef, String(event.user_id ?? event.sender?.user_id ?? ''), kind); // AI 始终感知

    // 2026-12-11 方案A：收到图就后台自动识图落盘（不依赖模型主动调工具）。
    // 【01:22 修正】原来写 !isOwner 想排除「她自己发的图」，但 isOwner 其实是「机主本人」——
    // 老大用自己 QQ 发图给我看，正是最该记住的场景，却被这行全挡掉（三轮真图实证 0 落盘）。
    // 要排除的是 AI 自己发的消息，那根本不走入站 handler，故这里不按 isOwner 过滤。
    // 只认含 image/sticker 的消息；取字节→识图→落盘全自动，异常全吞不卡消息流。
    if (Array.isArray(mediaList) && mediaList.some(isImageMedia)) {
      const autoMedia = mediaList.filter(isImageMedia);
      fetchMediaData(autoMedia).then((fetched) => {
        autoRememberViewed({ images: fetched, key, messageRef });
      }).catch(() => {});
    }

    // 「待续的事」抽取（2026-11-20）：从这条消息里看看有没有"以后要交代"的事，
    // 抽到就进 state/pending-topics.json，作为主动开口时的话题源。纯正则、零 token。
    absorbPendingTopic(key, sender, plainContent);

    const st = socialState(key);

    // 主动开口的回应追踪（2026-11-20）：连续几次主动开口都没人接，就更该闭嘴。
    // 这是社区里最一致的一条自控规则（ElliQ 的 availability score、专利 CN122633028A
    // 的「连续 3 次无回应频率减半」都指向它），也是"像人"和"像客服"的分界线。
    if (st.proactiveAwaitingSince && Date.now() - st.proactiveAwaitingSince >= 30_000) {
      st.proactiveUnanswered = 0;
      st.proactiveAwaitingSince = 0;
      log(`[wake-score] ${key} 主动开口有人接了，连击清零`);
    }

    // 退场中：收尾发言发出前不再接话，新消息进入摘要
    if (st.phase === 'exiting') {
      appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
      log(`社交模式：${key} 退场中，新消息转入摘要`);
      return 'handled';
    }

    // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
    if (st.phase === 'active' && triggerActiveDurationExit(key, st, Date.now())) {
      appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
      log(`社交模式：${key} 活跃超时退场中，新消息转入摘要`);
      return 'handled';
    }

    // 活跃 / 试探中：有新消息 → 保持活跃（或从试探回到活跃）
    if (st.phase === 'active' || st.phase === 'probing') {
      st.phase = 'active';
      st.lastActiveMessageAt = Date.now();
      st.probeDeadline = 0;
      // 私聊：发给你就是叫你，直接即时投递，不等轮询、不参与沉默
      if (kind === 'private') {
        const promptText = `${roleHint ? roleHint + '\n\n' : ''}${isOwner ? '【管理员】' : ''}${textContent}${mediaHintFor(key, messageRef, mediaList)}`;
        scheduleSocialReply(
          key, promptText,
          Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
          Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
          '私聊即时回应',
          false,
          mediaList
        );
        log(`社交模式：${key} 私聊活跃中收到消息，即时投递`);
        return 'handled';
      }
      log(`社交模式：${key} 活跃中收到消息，等待批量检测`);
      return 'handled';
    }

    // 启动阶段（观望）：触发条件 ① 明确对 AI 说（含引用机器人自己） ② 普通消息小概率
    // 指向性判断只基于当前消息自己的文字，不把引用原文算作"在叫 AI"
    const direct = isDirectAddress(plainContent, event, kind) || quoteTargetIsSelf;
    // 2026-11-20：随机那一支改由评分器裁决（默认 shadow，行为不变；见 src/wake-score.js）。
    // direct 是真正的硬触发，不过评分——被人点名了还挑三拣四就是装死。
    // 评分信号全部本地可得：是不是问句、有多长、是不是纯附和、是不是在吵架、
    // 同一个人是不是在刷屏、现在几点、有没有一件没问完的事。
    const sameSenderRecent = (social.recentMessages.get(key) ?? [])
      .filter((m) => m && m.sender === sender && Date.now() - (Number(m.time) || 0) <= 60_000).length;
    const wakeDecision = decideWake({
      scene: WAKE_SCENES.IDLE_MESSAGE,
      legacyProbability: Number(cfg.social?.triggerProbability ?? 0.15),
      config: wakeScoreConfig(),
      now: Date.now(),
      text: plainContent,
      isOwner,
      sameSenderRecent,
      proactiveUnanswered: st.proactiveUnanswered || 0,
      pendingTopics: pendingTopicsFor(key)
    });
    const randomTrigger = wakeDecision.trigger;
    // 回合判定试点（私聊单通道）：在 wake-score 下游为每条入站真人消息开一个句级闸门，
    // 记录"这句话是不是回我这条"。引用/召回内容标 source=recall，不算人说话。
    // 试点期只喂事件、不改变开口决策本身；积累样本后再推广到群聊。
    if (kind === 'private') {
      try {
        const gate = createTurnGate();
        turnGates.set(key, gate);
        gate.onEvent({ type: 'user/message', id: messageRef || `${Date.now()}`, source: 'user' });
      } catch {}
    }
    if (!direct && !randomTrigger) {
      appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
      // 不额外加一行日志：把评分摘要挂在原来那行尾巴上，日志行数不变
      log(`社交模式：观望中未触发 ${key}（${sender}：${plainContent.slice(0, 40)}）${formatScoreLine(WAKE_SCENES.IDLE_MESSAGE, wakeDecision)}`);
      return 'handled';
    }
    if (!direct && wakeDecision.trigger && !wakeDecision.legacyTrigger) {
      log(`社交模式：观望中由评分放行 ${key} ${formatScoreLine(WAKE_SCENES.IDLE_MESSAGE, wakeDecision)}`);
    }

    // 触发成功：进入活跃，贴最近上下文 + 当前消息 + 人格（仅此一次），让 AI 回复
    enterActive(key);
    // 2026-11-21：当前消息也走统一标签，否则这条混合路径里会出现
    // 「上下文用【我方】、当前消息用裸 sender」的不一致，模型更难对齐。
    const currentLine = `${speakerLabelOf({ isOwner, isSelf: false, sender })}：${textContent}`;
    const directionHint = textContent.includes('[引用') ? DIRECTION_HINT + '\n' : '';
    const replyInstruction = direct
      ? `请回复消息。\n${pronounHintFor(buildContextBlock(key))}${directionHint}${MULTI_MSG_HINT}`
      : `请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${pronounHintFor(buildContextBlock(key))}${directionHint}${MULTI_MSG_HINT}`;
    const promptText = `${roleHint ? roleHint + '\n\n' : ''}【群聊上下文】\n${buildContextBlock(key)}\n【当前消息】${currentLine}${mediaHintFor(key, messageRef, mediaList)}\n\n${replyInstruction}`;
    if (isOwner && kind === 'private') {
      log(`社交模式：管理员私聊触发，立即投递 ${key}`);
      await deliverPrompt(key, promptText, { media: mediaList });
    } else {
      scheduleSocialReply(
        key, promptText,
        Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
        Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
        '触发进入活跃',
        false,
        mediaList
      );
    }
    return 'handled';
  };
}