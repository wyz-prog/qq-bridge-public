// 整函数搬出：handlePokeNotice（91 行，原 src/bridge.js L26276~L26366）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHandlePokeNotice(deps) {
  const log = deps.log;
  const modeAllowed = deps.modeAllowed;
  const convKey = deps.convKey;
  const appendActivity = deps.appendActivity;
  const resolveGroupMemberName = deps.resolveGroupMemberName;
  const appendSocialV2Poke = deps.appendSocialV2Poke;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const cfg = deps.cfg;
  const currentMode = deps.currentMode;
  const socialV2 = deps.socialV2;

  async function handlePokeNotice(event) {
    if (!event || event.sub_type !== 'poke') return;
    const selfId = event.self_id;
    const groupId = event.group_id ?? event.groupId ?? null;
    const self = selfId != null ? String(selfId) : '';
    const sid = (v) => (v != null && String(v) !== '' ? String(v) : '');
    const targetId = sid(event.target_id ?? event.targetId);
    // 方向判定（2026-11-19 根修）：老代码 `sender_id ?? user_id` 太想当然——
    // NapCat/Lagrange 的私聊拍一拍常把「被拍的人（自己）」塞进 user_id，sender_id 反而缺省，
    // 于是 `senderId === self` 直接 return，入站拍一拍被静默丢掉；她只看到自己那条
    // 「我拍了拍你」，就误以为是自己拍别人 / 把这句话当成对方说的。
    // 现在：发起人只从「发送方字段」里取，优先非自己的那个；字段全不可用时用 target 判方向
    // （target 指向对方 = 自己拍出去的回显，丢掉；target 缺失或指向自己 = 对方拍了我）。
    const actorFields = [event.sender_id, event.sender?.user_id, event.user_id]
      .map(sid)
      .filter(Boolean);
    let senderId = actorFields.find((v) => v !== self) || '';
    // 原始字段留痕：NapCat 不同版本的私聊拍一拍字段给法不一样，出问题时能直接对上，
    // 不用再靠猜哪一版是「user_id 放自己」。
    log(`[poke] 字段 ${groupId != null ? '群 ' + groupId : '私聊'}｜sender_id=${sid(event.sender_id) || '-'} user_id=${sid(event.user_id) || '-'} target_id=${targetId || '-'} self=${self || '-'} action=${event.action ?? '-'} suffix=${event.suffix ?? '-'} → 发起人=${senderId || '待定'}`);
    let key;
    let kind;
    let id;
    if (groupId != null) {
      // 群聊：发起人字段缺失或全部指向自己都无法归属（后者是自己拍出去的回显，工具路径已记账）。
      if (!senderId) return;
      kind = 'group';
      id = String(groupId);
      key = convKey('group', id);
    } else {
      kind = 'private';
      if (!senderId) {
        // 2026-11-19 根修：私聊拍一拍「发起人字段不可用」时不能一律丢弃。
        // 用 target 判方向：
        //   · target 是对方 → 这是我们自己拍出去的回显，工具路径已记账，丢掉；
        //   · target 缺失或指向自己 → 是对方拍了我，只是 NapCat 没给发起人字段。
        if (targetId && self && targetId !== self) return;
        senderId = sid(cfg.ownerQQ);
        if (!senderId) return;
      }
      // 2026-12-15：私聊里 sender 与 target 指向同一个人是不可能的动作——
      // 实际是「我拍出去」的回显，NapCat 把发起人字段错填成了对方。
      // 不丢的话会记成「<qq-id> 戳了戳 <qq-id>」，模型当场分不清谁拍谁；
      // 工具路径（send-poke）已经记过一条「你拍了拍 老大」，这里丢掉才是对的。
      if (targetId && senderId && targetId === senderId && targetId !== self) return;
      id = String(senderId);
      key = convKey('private', id);
    }
    if (!modeAllowed(key, kind, id, cfg, currentMode)) return;
    if (currentMode !== 'reserved2') {
      appendActivity(`${key} 收到拍一拍事件（非 reserved2，仅记录）：${senderId} -> ${targetId}`);
      return;
    }
    let sender = senderId;
    if (kind === 'group' && senderId) {
      try {
        sender = await resolveGroupMemberName(Number(id), senderId) || senderId;
      } catch {}
    } else if (senderId && String(senderId) === String(cfg.ownerQQ ?? '')) {
      // 2026-12-15：私聊拍一拍原来把裸号写进正文（「<qq-id> 戳了戳 小吉」），
      // 模型得自己猜这串数字是谁。私聊只有一个对端，owner 直接写她的称呼。
      sender = '老大';
    }
    // 私聊只有一个对端：target 缺省时也按「拍的是她」理解，否则提示词里写不出方向。
    const targetIsSelf = kind === 'private'
      ? (!targetId || targetId === self)
      : (!!targetId && !!self && targetId === self);
    const isOwner = String(senderId) === String(cfg.ownerQQ ?? '');
    const msg = appendSocialV2Poke(key, {
      sender,
      userId: senderId || null,
      targetId: targetId || null,
      targetIsSelf,
      isOwner,
      groupId: groupId != null ? String(groupId) : null,
      action: event.action,
      suffix: event.suffix
    });
    if (!msg) return;
    appendActivity(`${key} 拍一拍事件：${msg.text.slice(0, 80)}`);
    if (currentMode !== 'reserved2') return;
    if (socialV2.paused) return;
    const st = getSocialV2State(key);
    if (!st.bootstrapSent) {
      st.bootstrapSent = true;
      saveSocialV2State();
      scheduleWakeV2(key, 'bootstrap');
    } else if (st.wakeConfig?.triggers?.poke) {
      scheduleWakeV2(key, 'poke');
    }
  }

  return handlePokeNotice;
}
