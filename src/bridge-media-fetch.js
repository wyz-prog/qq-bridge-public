// 整函数搬出：fetchMediaData（85 行，原 src/bridge.js L14048~L14132）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFetchMediaData(deps) {
  const fetchFaceMedia = deps.fetchFaceMedia;
  const toModelMedia = deps.toModelMedia;
  const fetchOneBotImage = deps.fetchOneBotImage;
  const MAX_MEDIA_COUNT = deps.MAX_MEDIA_COUNT;
  const MAX_MEDIA_BYTES = deps.MAX_MEDIA_BYTES;

  async function fetchMediaData(mediaList) {
    const out = [];
    let index = 0;
    let totalBytes = 0;
    for (const media of Array.isArray(mediaList) ? mediaList : []) {
      index += 1;
      if (index > MAX_MEDIA_COUNT) {
        out.push({ index, kind: media?.kind === 'face' ? 'face' : (media?.kind === 'sticker' ? 'sticker' : 'image'), text: `（超过单条上限 ${MAX_MEDIA_COUNT}，已跳过）` });
        continue;
      }
      if (!media || typeof media !== 'object') continue;
      if (media.kind === 'face') {
        const face = await fetchFaceMedia(media);
        // 这条链路是「模型主动调工具看某张图」的取数口，返回体是给 MCP 工具用的
        // { data, mimeType } 结构；动图在这里保持原样（拼图），不走视频转述，
        // 否则返回体里没有 data、工具侧拿到的是空图。
        const prep = face.buffer ? await toModelMedia(face.buffer, face.mimeType, `表情#${media.faceId ?? index}`, { video: false }) : null;
        if (prep?.ok) {
          if (totalBytes + prep.buffer.length > MAX_MEDIA_BYTES) {
            out.push({
              index,
              kind: 'face',
              faceId: media.faceId ? String(media.faceId) : undefined,
              ...(prep.localPath ? { localPath: prep.localPath } : {}),
              text: `（表情总大小超限，未内联${prep.localPath ? '；已落盘，可用本地路径单独查看' : ''}）`
            });
            continue;
          }
          totalBytes += prep.buffer.length;
          out.push({
            index,
            kind: 'face',
            faceId: media.faceId ? String(media.faceId) : undefined,
            mimeType: prep.mimeType,
            data: prep.buffer.toString('base64'),
            ...(prep.localPath ? { localPath: prep.localPath } : {}),
            text: [face.text || '', prep.note ? `（${prep.note}）` : ''].filter(Boolean).join(' ')
          });
        } else if (prep && !prep.ok) {
          out.push({ index, kind: 'face', faceId: media.faceId ? String(media.faceId) : undefined, text: `（获取失败：${prep.error}）` });
        } else {
          out.push({ index, kind: 'face', faceId: media.faceId ? String(media.faceId) : undefined, text: face.text || `[表情#${media.faceId}]` });
        }
      } else if (media.kind === 'video') {
        // 2026-12-24：视频是**原样直通**的，绝不能走 toModelMedia —— 那个函数是图片管线，
        // 拿 mp4 去缩/转码必然 ok:false，最后只剩一句「获取失败」，抽帧口就没料可用。
        // 体积上限卡在 fetchOneBotImage 里（16MB），超了会带一句可读的原因回来。
        const vid = await fetchOneBotImage(media);
        // 可选字段只挑有的带：五个字段各写一行展开太容易漏，改成一表驱动。
        const base = {};
        for (const k of ['file', 'url', 'fileSize', 'summary']) {
          if (media[k]) base[k] = String(media[k]);
        }
        if (vid?.buffer) {
          // 视频不受 MAX_MEDIA_BYTES（那是「一条消息里所有图加起来」的内联预算，通常几 MB）
          // 约束：一段视频动辄十几 MB，套这个预算等于永远「超限未内联」，抽帧口就永远拿不到料。
          // 它的上限在 fetchOneBotImage 里单独卡（16MB），超了那边直接不出 buffer。
          totalBytes += vid.buffer.length;
          out.push({
            index,
            kind: 'video',
            ...base,
            mimeType: vid.mimeType || 'video/mp4',
            data: vid.buffer.toString('base64'),
            text: '',
          });
        } else {
          out.push({ index, kind: 'video', ...base, text: `（视频获取失败${vid?.error ? `：${vid.error}` : ''}）` });
        }
      } else {
        const img = await fetchOneBotImage(media);
        const kind = media.kind === 'sticker' ? 'sticker' : 'image';
        const noun = kind === 'sticker' ? '表情' : '图片';
        const base = {
          index,
          kind,
          ...(media.file ? { file: String(media.file) } : {}),
          ...(media.url ? { url: String(media.url) } : {}),
          ...(media.emojiId ? { emojiId: String(media.emojiId) } : {}),
          ...(media.summary ? { summary: String(media.summary) } : {}),
          ...(media.subType ? { subType: String(media.subType) } : {})
        };
        // 同上面的表情分支：这是 MCP 取数口，动图必须留 data 字段给工具用。
        const prep = img?.buffer ? await toModelMedia(img.buffer, img.mimeType, `${noun}${index}`, { video: false }) : null;
        if (prep?.ok) {
          if (totalBytes + prep.buffer.length > MAX_MEDIA_BYTES) {
            // 内联不进去了，但落盘副本还在：给出路径让模型按需单独读，比直接说"看不到"强。
            out.push({
              ...base,
              ...(prep.localPath ? { localPath: prep.localPath } : {}),
              text: `（${noun}总大小超限，未内联${prep.localPath ? '；已落盘，可用本地路径单独查看' : ''}）`
            });
            continue;
          }
          totalBytes += prep.buffer.length;
          out.push({
            ...base,
            mimeType: prep.mimeType,
            data: prep.buffer.toString('base64'),
            ...(prep.localPath ? { localPath: prep.localPath } : {}),
            text: prep.note ? `（${prep.note}）` : ''
          });
        } else if (prep && !prep.ok) {
          out.push({ ...base, text: `（${noun}获取失败：${prep.error}）` });
        } else {
          out.push({ ...base, text: `（${noun}获取失败）` });
        }
      }
    }
    return out;
  }

  return fetchMediaData;
}
