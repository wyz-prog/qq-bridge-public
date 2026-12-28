// 整函数搬出：fetchMediaData（85 行，原 src/bridge.js L14048~L14132）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
//
// 2026-12-27：size 闸判「单函数有效行 ≥100 即红」，而它量的是函数体外延行数——把子函数
// 嵌在 createFetchMediaData 里面等于没拆。所以按「表情 / 视频 / 图片」三条互斥分支各抽一个
// **模块级**子函数，依赖用 ctx 显式传入，各自返回 { item, bytes }：主循环只负责上限判定与
// 字节累加，分支细节留在子函数里。
const faceIdOf = (media) => (media.faceId ? String(media.faceId) : undefined);
const localPathOf = (prep) => (prep.localPath ? { localPath: prep.localPath } : {});

// 表情分支：返回 { item, bytes }；bytes 只在真正内联成功时非零
async function fetchFaceItem(media, index, totalBytes, ctx) {
  const face = await ctx.fetchFaceMedia(media);
  // 这条链路是「模型主动调工具看某张图」的取数口，返回体是给 MCP 工具用的
  // { data, mimeType } 结构；动图在这里保持原样（拼图），不走视频转述，
  // 否则返回体里没有 data、工具侧拿到的是空图。
  const prep = face.buffer ? await ctx.toModelMedia(face.buffer, face.mimeType, `表情#${media.faceId ?? index}`, { video: false }) : null;
  if (prep?.ok) {
    if (totalBytes + prep.buffer.length > ctx.MAX_MEDIA_BYTES) {
      return {
        bytes: 0,
        item: {
          index,
          kind: 'face',
          faceId: faceIdOf(media),
          ...localPathOf(prep),
          text: `（表情总大小超限，未内联${prep.localPath ? '；已落盘，可用本地路径单独查看' : ''}）`
        }
      };
    }
    return {
      bytes: prep.buffer.length,
      item: {
        index,
        kind: 'face',
        faceId: faceIdOf(media),
        mimeType: prep.mimeType,
        data: prep.buffer.toString('base64'),
        ...localPathOf(prep),
        text: [face.text || '', prep.note ? `（${prep.note}）` : ''].filter(Boolean).join(' ')
      }
    };
  }
  if (prep && !prep.ok) {
    return { bytes: 0, item: { index, kind: 'face', faceId: faceIdOf(media), text: `（获取失败：${prep.error}）` } };
  }
  return { bytes: 0, item: { index, kind: 'face', faceId: faceIdOf(media), text: face.text || `[表情#${media.faceId}]` } };
}

// 视频分支：字节不计入内联预算（见下方注释），固定返回 bytes: 0
async function fetchVideoItem(media, index, ctx) {
  // 2026-12-24：视频是**原样直通**的，绝不能走 toModelMedia —— 那个函数是图片管线，
  // 拿 mp4 去缩/转码必然 ok:false，最后只剩一句「获取失败」，抽帧口就没料可用。
  // 体积上限卡在 fetchOneBotImage 里（16MB），超了会带一句可读的原因回来。
  const vid = await ctx.fetchOneBotImage(media);
  // 可选字段只挑有的带：五个字段各写一行展开太容易漏，改成一表驱动。
  const base = {};
  for (const k of ['file', 'url', 'fileSize', 'summary']) {
    if (media[k]) base[k] = String(media[k]);
  }
  if (vid?.buffer) {
    // 视频不受 MAX_MEDIA_BYTES（那是「一条消息里所有图加起来」的内联预算，通常几 MB）
    // 约束：一段视频动辄十几 MB，套这个预算等于永远「超限未内联」，抽帧口就永远拿不到料。
    // 它的上限在 fetchOneBotImage 里单独卡（16MB），超了那边直接不出 buffer。
    // 视频字节也不计入 totalBytes 内联预算池：否则会把同消息后续图片的额度吃掉。
    return {
      bytes: 0,
      item: { index, kind: 'video', ...base, mimeType: vid.mimeType || 'video/mp4', data: vid.buffer.toString('base64'), text: '' }
    };
  }
  return { bytes: 0, item: { index, kind: 'video', ...base, text: `（视频获取失败${vid?.error ? `：${vid.error}` : ''}）` } };
}

// 图片 / 贴纸分支
async function fetchImageItem(media, index, totalBytes, ctx) {
  const img = await ctx.fetchOneBotImage(media);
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
  const prep = img?.buffer ? await ctx.toModelMedia(img.buffer, img.mimeType, `${noun}${index}`, { video: false }) : null;
  if (prep?.ok) {
    if (totalBytes + prep.buffer.length > ctx.MAX_MEDIA_BYTES) {
      // 内联不进去了，但落盘副本还在：给出路径让模型按需单独读，比直接说"看不到"强。
      return {
        bytes: 0,
        item: {
          ...base,
          ...localPathOf(prep),
          text: `（${noun}总大小超限，未内联${prep.localPath ? '；已落盘，可用本地路径单独查看' : ''}）`
        }
      };
    }
    return {
      bytes: prep.buffer.length,
      item: { ...base, mimeType: prep.mimeType, data: prep.buffer.toString('base64'), ...localPathOf(prep), text: prep.note ? `（${prep.note}）` : '' }
    };
  }
  if (prep && !prep.ok) return { bytes: 0, item: { ...base, text: `（${noun}获取失败：${prep.error}）` } };
  return { bytes: 0, item: { ...base, text: `（${noun}获取失败）` } };
}

export function createFetchMediaData(deps) {
  const ctx = {
    fetchFaceMedia: deps.fetchFaceMedia,
    toModelMedia: deps.toModelMedia,
    fetchOneBotImage: deps.fetchOneBotImage,
    MAX_MEDIA_BYTES: deps.MAX_MEDIA_BYTES
  };
  const MAX_MEDIA_COUNT = deps.MAX_MEDIA_COUNT;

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
      let r;
      if (media.kind === 'face') r = await fetchFaceItem(media, index, totalBytes, ctx);
      else if (media.kind === 'video') r = await fetchVideoItem(media, index, ctx);
      else r = await fetchImageItem(media, index, totalBytes, ctx);
      if (r.bytes) totalBytes += r.bytes;
      out.push(r.item);
    }
    return out;
  }

  return fetchMediaData;
}
