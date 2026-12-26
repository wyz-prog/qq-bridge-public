// 整函数搬出：resolveMediaList（84 行，原 src/bridge.js L13964~L14047）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveMediaList(deps) {
  const fetchFaceMedia = deps.fetchFaceMedia;
  const toModelMedia = deps.toModelMedia;
  const fetchOneBotImage = deps.fetchOneBotImage;
  const personHintFor = deps.personHintFor;
  const textHintFor = deps.textHintFor;
  const resolveSessionModel = deps.resolveSessionModel;
  const MAX_MEDIA_COUNT = deps.MAX_MEDIA_COUNT;
  const MAX_MEDIA_BYTES = deps.MAX_MEDIA_BYTES;
  const SEND_IMAGES = deps.SEND_IMAGES;
  const convertImagesToText = deps.convertImagesToText;
  const stickerLabel = deps.stickerLabel;
  const kindOfKey = deps.kindOfKey;
  const log = deps.log;

  async function resolveMediaList(mediaList, key = null) {
    const parts = [];
    let index = 0;
    let totalBytes = 0;
    for (const media of Array.isArray(mediaList) ? mediaList : []) {
      index += 1;
      if (index > MAX_MEDIA_COUNT) {
        parts.push({ type: 'text', text: `[图片/表情 ${index}（超过单条上限 ${MAX_MEDIA_COUNT}，已跳过）]` });
        continue;
      }
      if (!media || typeof media !== 'object') continue;
      if (media.kind === 'face') {
        const face = await fetchFaceMedia(media);
        // 内置 QQ 表情是小静态图/极短 GIF，本来就带 qface 文字标签，不值得为它多打一次视频 API。
        const prep = face.buffer ? await toModelMedia(face.buffer, face.mimeType, `表情#${media.faceId ?? index}`, { video: false }) : null;
        if (prep?.ok) {
          if (totalBytes + prep.buffer.length > MAX_MEDIA_BYTES) {
            parts.push({ type: 'text', text: `[表情${index}（图片总大小超限，已跳过）]` });
            continue;
          }
          totalBytes += prep.buffer.length;
          if (face.text) parts.push({ type: 'text', text: face.text });
          if (prep.note) parts.push({ type: 'text', text: `（${prep.note}）` });
          // 2026-10-27：纯文本模型（如 glm-4.5-flash）收到 image part 会直接 1210 报错，
          // 由 cfg.socialV2.media.sendImages 控制是否真的把图塞进模型；关掉时只留上面的文字标签。
          if (SEND_IMAGES) parts.push({ type: 'image', mediaType: prep.mimeType, data: prep.buffer.toString('base64'), name: `face-${media.faceId}.${(prep.mimeType || 'png').split('/')[1]}` });
        } else if (prep && !prep.ok) {
          // 压不到可用体积：明确说明原因，别让模型对着「（获取失败）」瞎猜。
          parts.push({ type: 'text', text: `[表情${index}（${prep.error}）]` });
        } else {
          parts.push({ type: 'text', text: face.text || `[表情#${media.faceId}]` });
        }
      } else {
        const img = await fetchOneBotImage(media);
        const sticker = media.kind === 'sticker';
        // 2026-12-15：summary 里的方括号直接拼会变成「[表情:[哦鲸鲸]]」这种双括号，
        // 而且 image 段的表情（动画表情/收藏表情）以前完全拿不到名字。统一走 stickerLabel：
        // 认得出名字就「[表情包:名字]」，普通照片还是「[图片N]」。
        const named = stickerLabel(media.summary);
        const label = named ?? (sticker ? `[表情包${index}]` : `[图片${index}]`);
        const prep = img?.buffer ? await toModelMedia(img.buffer, img.mimeType, `${label}`) : null;
        if (prep?.described) {
          // 动图已经按时间轴转述成文字：这段文字就是这条媒体给模型的全部内容。
          // 这里刻意不塞 image part —— 一是拼图只剩 N 张静止快照、正是要摆脱的东西，
          // 二是 described 结果没有 buffer，任何 buffer.length 的写法都会直接崩。
          // 也不占 MAX_MEDIA_BYTES：文字比原图小几个量级，没必要为它挤掉后面的图。
          parts.push({ type: 'text', text: `${label}${prep.description}` });
          if (prep.note) parts.push({ type: 'text', text: `（${prep.note}）` });
        } else if (prep?.ok) {
          if (totalBytes + prep.buffer.length > MAX_MEDIA_BYTES) {
            parts.push({ type: 'text', text: `${label}（图片总大小超限，已跳过）` });
            continue;
          }
          totalBytes += prep.buffer.length;
          parts.push({ type: 'text', text: label });
          if (prep.note) parts.push({ type: 'text', text: `（${prep.note}）` });
          // 多人图旁注 + 本地OCR：只对前 3 张跑，避免轮次被检测拖长；单人图不注入（省 token）。
          if (index <= 3) {
            const [personHint, textHint] = await Promise.all([personHintFor(prep.buffer), textHintFor(prep.buffer)]);
            if (personHint) parts.push({ type: 'text', text: personHint });
            if (textHint) parts.push({ type: 'text', text: textHint });
          }
          if (SEND_IMAGES) parts.push({ type: 'image', mediaType: prep.mimeType, data: prep.buffer.toString('base64'), name: `qq-${sticker ? 'sticker' : 'image'}-${index}.${(prep.mimeType || 'image/jpeg').split('/')[1]}` });
        } else if (prep && !prep.ok) {
          parts.push({ type: 'text', text: `${label}（${prep.error}）` });
        } else {
          parts.push({ type: 'text', text: `${label}（获取失败）` });
        }
      }
    }
    // 识图在这里收口：两处调用点（唤醒轮 / 直投轮）都走 resolveMediaList，
    // 所以只需在出口转一次，不必改两个调用点。
    // 2026-11-05：出口要带上「本轮是哪一档」，才能只在看不见图的档上开识图插件。
    // 此刻 ensureSession 里的 ensureChatModel 已经 apply 过，resolveSessionModel
    // 拿到的就是这一轮真正要说话的模型；inherit（模型由 DSH 侧决定）视为看不见。
    let target = null;
    try {
      const sel = resolveSessionModel(key);
      if (sel && !sel.inherit) target = { provider: sel.provider, model: sel.model };
    } catch (error) {
      log(`[image] 解析本轮模型失败，按「看不见图」处理（走识图插件）：${error?.message ?? error}`);
    }
    return await convertImagesToText(parts, target, { blindTextOnly: kindOfKey(key) === 'group', viewKey: key });
  }

  return resolveMediaList;
}
