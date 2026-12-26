/**
 * auto-viewed-image-lib.js —— 收图即自动识图并落盘（方案 A，2026-12-11）
 *
 * 背景：别人发图在她消息流里只是 [图片] 占位，靠她主动调 qq_get_message_images +
 * vision_describe 才「看见」——实测她常常不调（01:00 那轮发了 6 张图，工具 0 次调用，
 * 还写了条「对方发多张图让我辨认时」的经验，其实没真看）。所以记忆缺的不是落盘点，
 * 而是上游「看图动作」根本没发生。
 *
 * 本 lib 让桥接在【收到别人发的图】时，后台自动：取图字节 → 视觉描述 → 落盘，
 * 不依赖模型主动调工具。desc 函数由 bridge.js 注入（worker 失败回落 Agnes），
 * 避免本 lib 反向依赖 bridge.js 内部函数造成循环依赖。
 *
 * 红线（与 viewed-image-memory-lib 一致）：
 *   - 识图/落盘失败绝不影响消息主流程：本 lib 内部全吞异常，bridge 调用处也不 await；
 *   - 只记画面描述文本，不存图片字节；
 *   - 开关 rememberViewedImages=false 时完全不做事；
 *   - 去重交给 recordViewedImage（同 key + 同描述 hash 不重复）；
 *   - 非图片（表情包 face/sticker）、她自己发的图（isOwner）都不自动记。
 */

import { recordViewedImage, hashText, hasViewedImageHash } from './viewed-image-memory-lib.js';
import { imagePHash } from './image-identity.js';

/** 图片类 media 判定：只认 image / sticker（sticker 也算图片内容），排除纯 face 表情。 */
export function isImageMedia(m) {
  if (!m || typeof m !== 'object') return false;
  const kind = String(m.kind || '');
  return kind === 'image' || kind === 'sticker';
}

/**
 * 从取图端点返回的 images 里挑出可识图的项（有 base64 data 或本地路径字节）。
 * @param {Array} images fetchMediaData 的返回
 * @returns {Array<{data:string,mimeType:string,label:string,index:number}>}
 */
export function pickDescribable(images) {
  const out = [];
  (Array.isArray(images) ? images : []).forEach((img, i) => {
    if (!img || typeof img !== 'object') return;
    const data = String(img.data || '');
    if (!data) return; // 没内联字节（超限/失败）就跳过；本地路径那条留给模型自己用
    const mime = String(img.mimeType || img.mediaType || 'image/jpeg');
    if (!mime.startsWith('image/')) return;
    out.push({ data, mimeType: mime, label: String(img.text || img.kind || `图片${img.index ?? i + 1}`), index: img.index ?? i + 1 });
  });
  return out;
}

/**
 * 自动识图主流程（异步）。desc 由 bridge 注入：async ({dataBase64,mimeType,label}) => text
 * 任一失败都吞掉、返回统计，绝不抛。
 * @returns {{seen:number, described:number, failed:number, disabled?:boolean}}
 */
export async function autoRememberImages({
  images = [], key = '', messageRef = '', via = '收图自动识图', desc = null,
  enabled = true, record = recordViewedImage, seenBefore = hasViewedImageHash, phashOf = imagePHash, now = Date.now(),
} = {}) {
  const stat = { seen: 0, described: 0, failed: 0, dupImage: 0 };
  try {
    if (enabled === false) return { ...stat, disabled: true };
    if (typeof desc !== 'function') return { ...stat, failed: 1 };
    const targets = pickDescribable(images);
    stat.seen = targets.length;
    for (const t of targets) {
      try {
        // 2026-12-11：先按「图身份」查一遍，看过就直接跳过 —— 不调视觉模型、不落第二条记忆。
        // 这条是「看了图还重复」的正解：同一张图重发时描述措辞会变，旧的「描述 hash」去重拦不住，
        // 于是她每轮都当新图说一遍；改成认字节 hash 后，同一张图只说一次（还省一次识图调用）。
        const imgHash = hashText(t.data);
        // 画面指纹（dHash）：兜住「同一张图放大/重新编码后重发」。解码失败返回 ''，退化成只有字节去重。
        let phash = '';
        try { phash = typeof phashOf === 'function' ? String(await phashOf(t.data) || '') : ''; } catch { phash = ''; }
        try {
          if (typeof seenBefore === 'function' && seenBefore({ key, imgHash, phash })) { stat.dupImage += 1; continue; }
        } catch { /* 查询失败就照常识图，不阻断 */ }
        const text = String(await desc({ dataBase64: t.data, mimeType: t.mimeType, label: t.label })).trim();
        if (!text) { stat.failed += 1; continue; }
        const r = record({
          text, key, via, imgHash, phash,
          label: `${String(key || 'home')}#${String(messageRef || imgHash.slice(0, 8))}`,
          at: now,
        });
        if (r && r.ok !== false) stat.described += 1; else stat.failed += 1;
      } catch {
        stat.failed += 1; // 单张失败不影响其余，更不影响消息流
      }
    }
    return stat;
  } catch {
    return { ...stat, failed: stat.failed || 1 };
  }
}
