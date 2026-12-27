// 整函数搬出：appendSocialV2Poke（60 行，原 src/bridge.js L18762~L18821）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAppendSocialV2Poke(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;
  const cfg = deps.cfg;

  function appendSocialV2Poke(key, { sender, userId, targetId, targetIsSelf, isOwner = false, groupId = null, action = '', suffix = '' }) {
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const actor = String(sender || userId || '未知');
    // 2026-12-02：目标写「小吉」不写「你」。这行会被 speakerLabelOf 标成【对方】，
    // 正文里的「你」按人称对照表指对方，可拍一拍的「你」实际指小吉——代词会打架。
    const target = targetIsSelf ? '小吉' : (String(targetId || '未知'));
    const actionText = action ? String(action) : '拍了拍';
    const suffixText = suffix ? ` ${String(suffix)}` : '';
    // 2026-12-15：QQ 的超级表情（放大招、抱抱、比心…）走的是同一个 notify/poke 通道，
    // 原来前缀一律写「[拍一拍]」，模型把所有互动表情都当成了拍一拍。
    // 这里按动作词分流；认不出的归「互动表情」，至少不再冒充拍一拍。
    const eventLabel = /^(拍了拍|poke|拍一拍)$/i.test(actionText)
      ? '拍一拍'
      : (actionText === '戳了戳' ? '戳一戳' : '互动表情');
    const text = `[${eventLabel}] ${actor} ${actionText} ${target}${suffixText}`.slice(0, 200);
    // 2026-12-15：同一个戳 60 秒内只入账一次。QQ 偶发把同一个 notice 投两遍，
    // 重复的那条会被当成新动静二次唤醒，她就连着回好几句「戳到我身上」。
    const lastPoke = [...(st.recentMessages || [])].reverse().find((m) => m && m.kind === 'poke');
    if (lastPoke && lastPoke.text === text && Date.now() - Number(lastPoke.time || 0) < 60000) {
      log(`[poke] 60s 内重复的 ${eventLabel} 已丢弃：${text.slice(0, 60)}`);
      return null;
    }
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: null,
      sender: actor,
      userId: userId != null ? String(userId) : null,
      text,
      plain: text,
      tail: text,
      kind: 'poke',
      quoteTargetIsSelf: !!targetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf: false,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      poke: { targetId: targetId != null ? String(targetId) : null, targetIsSelf: !!targetIsSelf, groupId: groupId != null ? String(groupId) : null },
      time: Date.now()
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    // 同上：拍一拍这类新动静也不作废观察（它同样只是「别人在动」，不是自己参与）。
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    // no-emotion-ledger: 拍一拍不是「一句要回的话」，不落 recordInboundAt。
    // 落了会把 coldStreak 清零、让退避以为「已经有人理过」，反而掩盖真的没回。
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    // 驻留回合计量：这次唤醒之后又进了多少条新消息。到阈值就允许收尾，
    // 免得刷屏群里「越回越多、永远收不下班」。只统计入站（这里与拍一拍两处）。
    if (st.wakeTurn && typeof st.wakeTurn === 'object') {
      st.wakeTurn.incoming = (Number(st.wakeTurn.incoming) || 0) + 1;
    }
    saveSocialV2State();
    return msg;
  }

  return appendSocialV2Poke;
}
