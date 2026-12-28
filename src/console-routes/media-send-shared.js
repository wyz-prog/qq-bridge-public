// 媒体发送路由的四个公共小工具（2026-12-28 从 console-routes-media-send.js 拆出）
//
// 为什么拆：console-routes-media-send.js 787 行、离 src 的 800 行上限只剩 13 行（file-cap-gate 口径）。
// 这四个函数是「引用解析 / 限频占位 / 占位退还 / 记账气泡」，全凭参数 d、st 办事，不碰模块内其它常量，
// 所以可以整段搬走，主文件 import 回来即可，调用处与语义一字不改。
//
// 拆出去的边界：只搬不依赖闭包状态的工具；各 handler 与 create*Routes 仍留在主文件。

/** 引用消息：格式校验 + 解析。三处的差别只有报错文案要不要带"用 qq_get_message_detail 查看"。 */
export async function resolveReplyCtx(d, key, kind, id, replyToMessageId, { shortHint = false } = {}) {
  const raw = replyToMessageId;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, quoted: null, messageId: raw };
  }
  const mid = String(raw).trim();
  if (!/^-?[1-9]\d*$/.test(mid)) {
    d.sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
    return { ok: false };
  }
  const resolved = await d.resolveReplyTargetV2(d.getSocialV2State(key), kind, id, mid);
  if (!resolved) {
    d.sendJson({
      ok: false,
      error: shortHint
        ? '无法解析被引用消息，请确认 message id 正确且属于当前会话'
        : '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）',
    }, 400);
    return { ok: false };
  }
  return { ok: true, quoted: resolved.info, messageId: resolved.messageId };
}

/** 发送限频：占一个名额，占不到就 false（调用方回 429）。计数表 500 条封顶。 */
export function takeSendSlot(st, sendCfg, now) {
  const maxMinute = Number(sendCfg.maxSendPerMinute) || 0;
  const maxHour = Number(sendCfg.maxSendPerHour) || 0;
  // 从表尾（最新）倒着数：表是升序追加的，一旦某条已经超过 1 小时，更早的都不用再看。
  // 2026-12-28 审查建议：原来整表正序扫，500 条封顶时最坏要全扫一遍。
  let recentMinute = 0;
  let recentHour = 0;
  const times = st.sendTimes || [];
  for (let i = times.length - 1; i >= 0; i -= 1) {
    const age = now - times[i];
    if (age >= 3600000) break;
    recentHour += 1;
    if (age < 60000) recentMinute += 1;
  }
  if ((maxMinute > 0 && recentMinute + 1 > maxMinute) || (maxHour > 0 && recentHour + 1 > maxHour)) return false;
  st.sendTimes.push(now);
  if (st.sendTimes.length > 500) st.sendTimes.splice(0, st.sendTimes.length - 500);
  return true;
}

/** 发送失败要把刚占的名额还回去，否则一次失败就把用户锁死一分钟（实测过发送失败后 429）。 */
export function dropSendSlot(st, now) {
  const idx = st.sendTimes.indexOf(now);
  if (idx >= 0) st.sendTimes.splice(idx, 1);
  // 退还只会让表变短，这里本来就不需要再截一次（2026-12-28 审查建议；封顶在 takeSendSlot 里做）
}

/**
 * 把"我发了一条"记进二代会话历史，并裁到 recentLimit。sticker 只在发表情时给。
 * media/hasMedia 2026-12-24 补：她发出去的图以前只记一句文字、media 恒空，事后自己看不了。
 */
export function pushSelfBubble(d, st, { messageId, text, sticker, media }) {
  const mediaList = Array.isArray(media) ? media : [];
  // text 与 plain 是同一个值的两列，只裁一次（2026-12-28 审查建议）
  const clipped = d.truncateText(text, 200);
  st.recentMessages.push({
    messageId: messageId ? String(messageId) : null,
    sender: '我',
    text: clipped,
    plain: clipped,
    quoteTargetIsSelf: false,
    isOwner: false,
    ownerLabel: '',
    isSelf: true,
    media: mediaList,
    hasMedia: mediaList.length > 0,
    forwardIds: [],
    hasForward: false,
    ...(sticker ? { sticker } : {}),
    time: Date.now(),
  });
  const recentLimit = Number(d.getCfg().socialV2?.context?.recentLimit) || 100;
  if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
}
