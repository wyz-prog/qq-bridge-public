// 整函数搬出：resolveRefImageFromMessage（11 行，原 src/bridge.js L5479~L5489）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveRefImageFromMessage(deps) {
  const getSocialV2State = deps.getSocialV2State;
  const fetchOneBotImage = deps.fetchOneBotImage;

  async function resolveRefImageFromMessage(key, messageRef) {
    const st = getSocialV2State(key);
    const found = (st.recentMessages || []).find((m) => m && (String(m.seq) === String(messageRef) || (m.messageId && String(m.messageId) === String(messageRef))));
    if (!found) throw new Error('找不到参考图所在的消息：请确认 refMessageId 有效且属于当前会话');
    const mediaList = Array.isArray(found.media) ? found.media : [];
    const media = mediaList.find((m) => m && (m.kind === 'image' || m.kind === 'sticker'));
    if (!media) throw new Error('这条消息里没有可作参考的图片/表情');
    const img = await fetchOneBotImage(media);
    if (!img?.buffer) throw new Error('无法安全获取该图片的字节，已拒绝作为参考图');
    return img;
  }

  return resolveRefImageFromMessage;
}
