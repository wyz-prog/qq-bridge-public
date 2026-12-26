// 整段搬出：archiveRecallEvent（原 src/bridge.js L13735~L13763，共 29 行）
// 箭头闭包逐字保留；闭包外依赖全部显式注入。
export function createArchiveRecallEvent(deps) {
  const STATE_DIR = deps.STATE_DIR;
  const appendRecallArchive = deps.appendRecallArchive;
  const log = deps.log;
  const social = deps.social;
  const socialV2 = deps.socialV2;
  const truncateText = deps.truncateText;

  return (kind, event) => {
    const chatId = kind === 'group' ? event?.group_id : event?.user_id;
    if (chatId == null) return;
    const key = kind === 'group' ? `group:${chatId}` : `private:${chatId}`;
    const messageId = event?.message_id != null ? String(event.message_id) : '';
    // 一代缓冲与二代会话缓冲都查一遍：reserved2 下消息存在 socialV2.conversations 里
    const v2Recent = socialV2.conversations.get(key)?.recentMessages;
    // 一代缓冲只取一次：pool 与 purge 用同一个数组引用，避免两次 get 之间被换掉时摘错对象（审查 2fa273c）
    const v1Recent = social.recentMessages.get(key) ?? [];
    const pool = [
      ...v1Recent,
      ...(Array.isArray(v2Recent) ? v2Recent : [])
    ];
    const hit = messageId ? [...pool].reverse().find((m) => String(m?.messageId ?? '') === messageId) : null;
    const text = hit ? String(hit.text || hit.plain || '') : '';
    // 撤回不只是留档：缓冲里那条也要摘掉，否则它还会被当成「最近上下文」继续注入
    // （2026-12-24 现场：私聊消息删了，两小时后小吉嘴里还能带出那句）。
    // 只摘同一条 id，不整段清空；两代缓冲都摘。
    const purge = (arr) => {
      if (!Array.isArray(arr) || !messageId) return 0;
      let n = 0;
      for (let i = arr.length - 1; i >= 0; i -= 1) {
        if (String(arr[i]?.messageId ?? '') === messageId) { arr.splice(i, 1); n += 1; }
      }
      return n;
    };
    const purged = purge(v1Recent) + purge(v2Recent);
    appendRecallArchive(STATE_DIR, {
      recalledAt: Date.now(),
      kind,
      key,
      chatId: String(chatId),
      operatorId: event?.operator_id != null ? String(event.operator_id) : '',
      userId: event?.user_id != null ? String(event.user_id) : '',
      messageId,
      found: !!hit,
      sender: hit ? String(hit.sender ?? '') : '',
      senderQq: hit ? String(hit.qq ?? '') : '',
      text,
      messageAt: hit?.time ?? null
    });
    log(`[撤回] ${key} 撤回 ${messageId || '未知 id'}${text ? `：「${truncateText(text, 40)}」` : '（缓冲里没有原文，只记事件）'}${purged ? `｜缓冲已摘 ${purged} 处` : ''}`);
  };
}
