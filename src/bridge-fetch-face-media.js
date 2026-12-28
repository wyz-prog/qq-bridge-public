// 整函数搬出：fetchFaceMedia（36 行，原 src/bridge.js L11635~L11670）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFetchFaceMedia(deps) {
  const safeFetchBuffer = deps.safeFetchBuffer;
  const mimeFromUrl = deps.mimeFromUrl;
  const looksLikeImageBuffer = deps.looksLikeImageBuffer;
  const unzipFirstImageBuffer = deps.unzipFirstImageBuffer;
  const mimeFromBuffer = deps.mimeFromBuffer;
  const log = deps.log;
  const acceptImageBuffer = deps.acceptImageBuffer;
  const MAX_MEDIA_BYTES = deps.MAX_MEDIA_BYTES;
  const bot = deps.bot;

  async function fetchFaceMedia(media) {
    const faceId = Number(media.faceId);
    // 系统小表情（face 段）：只有数字 id 才有对应实体；拿不到时至少保留 summary 文案。
    const fallbackText = media.summary ? `[表情:${media.summary}]` : `[表情#${media.faceId}]`;
    if (!Number.isInteger(faceId) || faceId <= 0) return { text: fallbackText };

    // ① 经典小黄脸/部分超级表情：qzone 表情图按 id 直取（gif 是动图，走后续抽帧）。
    for (const url of [`https://imgcache.qq.com/qzone/em/e${faceId}.gif`, `https://imgcache.qq.com/qzone/em/e${faceId}.png`]) {
      try {
        const fetched = await safeFetchBuffer(url, MAX_MEDIA_BYTES);
        const accepted = acceptImageBuffer(fetched.buffer, `表情 ${faceId}`);
        if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(url), text: '' };
      } catch { /* 该 id 在 CDN 上不存在是常态，往下走 */ }
    }

    // ② 网关表情实体：url 通常是 zip，解包取图；个别实现给的是直链图片，先按图试一次。
    try {
      const face = await bot.fetchFaceEntity(faceId);
      if (face && typeof face === 'object' && face.url) {
        const desc = face.q_des || (Array.isArray(face.emoji_name_alias) && face.emoji_name_alias[0]) || '';
        try {
          const fetched = await safeFetchBuffer(String(face.url), MAX_MEDIA_BYTES);
          const inner = looksLikeImageBuffer(fetched.buffer) ? fetched.buffer : unzipFirstImageBuffer(fetched.buffer);
          if (inner) {
            return { buffer: inner, mimeType: mimeFromBuffer(inner) || mimeFromUrl(face.url), text: desc ? `[表情:${desc}]` : '' };
          }
        } catch (error) {
          log(`表情图片抓取失败 #${faceId}: ${error?.message ?? error}`);
        }
        return { text: desc ? `[表情:${desc}]` : fallbackText };
      }
    } catch (error) {
      log(`fetchFaceEntity 失败: ${error?.message ?? error}`);
    }
    return { text: fallbackText };
  }

  return fetchFaceMedia;
}
