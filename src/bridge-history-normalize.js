// 整函数搬出：normalizeHistoryMessage（64 行，原 src/bridge.js L21333~L21396）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createNormalizeHistoryMessage(deps) {
  const stickerLabel = deps.stickerLabel;
  const truncateText = deps.truncateText;
  const truncateTextTail = deps.truncateTextTail;
  const HISTORY_MESSAGE_FLAG = deps.HISTORY_MESSAGE_FLAG;
  const aiSent = deps.aiSent;
  // selfUserId 支持传取值函数：登录回调是异步的（stage-01b getLoginInfo().then 才赋值），
  // 若在实例创建时按值固化空串，登录后 scope.selfUserId 刷新也传不进已建实例，
  // 导致历史回显里自己发的号被误判 isSelf=false（指纹/幂等账本一并漏记）。传函数则每次实时取。
  const resolveSelfUserId = typeof deps.selfUserId === 'function' ? deps.selfUserId : () => deps.selfUserId;
  const cfg = deps.cfg;

  function normalizeHistoryMessage(raw, ownerKey = '') {
    if (!raw || typeof raw !== 'object') return null;
    const id = raw.message_id ?? raw.messageId;
    if (id == null || id === '') return null;

    const timeRaw = Number(raw.time);
    const time = Number.isFinite(timeRaw) && timeRaw > 0
      ? (timeRaw < 1e12 ? timeRaw * 1000 : timeRaw) // < 1e12 必是秒
      : 0;

    const sender = raw.sender && typeof raw.sender === 'object' ? raw.sender : {};
    const userId = sender.user_id ?? raw.user_id ?? null;
    const senderName = String(sender.card || sender.nickname || userId || '未知');

    // 只提取文本，媒体段用占位符：补历史的目的是「知道刚才发生了什么」，不是重放媒体。
    let text = '';
    if (Array.isArray(raw.message)) {
      for (const seg of raw.message) {
        if (!seg || typeof seg !== 'object') continue;
        switch (seg.type) {
          case 'text': text += String(seg.data?.text ?? ''); break;
          case 'at': text += `@${seg.data?.qq ?? ''}`; break;
          // 2026-12-15：补历史带的 summary 同样是表情名（"[哦鲸鲸]"），别一律写成 [图片]。
          case 'image': case 'mface': text += stickerLabel(seg.data?.summary) ?? '[图片]'; break;
          case 'face': text += '[表情]'; break;
          case 'record': text += '[语音]'; break;
          case 'video': text += '[视频]'; break;
          default: break;
        }
      }
    }
    if (!text) text = String(raw.raw_message ?? raw.rawMessage ?? '');

    const sid = resolveSelfUserId();
    const isSelf = sid ? String(userId) === String(sid) : false;
    const isOwner = cfg.ownerQQ ? String(userId) === String(cfg.ownerQQ) : false;
    // 「她发的」还是「老大用小吉的号手动打的」（2026-10-31 老大：「他账号有一些话
    // 是我用它账号发的，不要乱加记忆」）。两种情况在 QQ 历史里长得一模一样：
    // 同一个号、同一条气泡。唯一能分辨的是桥接有没有发过这句 —— 对不上指纹的，
    // 一律标 byHuman，不往她的记忆里灌。
    const byHuman = isSelf && ownerKey
      ? !aiSent.wasSentByBridge(ownerKey, text, time || Date.now())
      : false;

    return {
      seq: 0,
      messageId: String(id),
      sender: senderName,
      userId: userId != null ? String(userId) : null,
      text: truncateText(text, 200),
      plain: truncateText(text, 200),
      tail: truncateTextTail(text, 200),
      quoteTargetIsSelf: false,
      isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf,
      byHuman,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      [HISTORY_MESSAGE_FLAG]: true,
      time: time || Date.now()
    };
  }

  return normalizeHistoryMessage;
}
