// 整函数搬出：saveMemeV2（29 行，原 src/bridge.js L4263~L4291）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveMemeV2(deps) {
  const memeEnabled = deps.memeEnabled;
  const memeCollectCfg = deps.memeCollectCfg;
  const getSocialV2State = deps.getSocialV2State;
  const fetchOneBotImage = deps.fetchOneBotImage;
  const persistMemeBuffer = deps.persistMemeBuffer;

  async function saveMemeV2(key, options = {}) {
    if (!memeEnabled()) throw new Error('本地表情库已关闭（socialV2.memes.enabled = false）');
    const ccfg = memeCollectCfg();
    if (ccfg.enabled === false) throw new Error('AI 收藏表情已关闭（socialV2.memes.collect.enabled = false）');
    const messageRef = String(options.messageRef ?? '').trim();
    if (!messageRef) throw new Error('messageId 不能为空：请传那条含图片/表情的消息 id');

    const st = getSocialV2State(key);
    const found = (st.recentMessages || []).find(
      (m) => m && (String(m.seq) === messageRef || (m.messageId && String(m.messageId) === messageRef))
    );
    if (!found) throw new Error('找不到这条消息，请确认 messageId 有效且属于当前会话（取 read_chat 读到的消息 id/ref）');
    const mediaList = (Array.isArray(found.media) ? found.media : [])
      .filter((m) => m && (m.kind === 'image' || m.kind === 'sticker'));
    if (!mediaList.length) throw new Error('这条消息里没有图片或表情，没东西可收藏');
    // 优先表情：群里同一句话既带表情又带图的情况极少，但表情才是我们想要的。
    const media = mediaList.find((m) => m.kind === 'sticker') || mediaList[0];

    const img = await fetchOneBotImage(media);
    if (!img?.buffer) throw new Error('无法安全获取这张图的字节，已拒绝收藏');
    return persistMemeBuffer(key, {
      buffer: img.buffer,
      mimeType: img.mimeType,
      category: options.category,
      label: options.label,
      note: options.note,
      source: String(found.sender || found.ownerLabel || '') || '会话'
    });
  }

  return saveMemeV2;
}
