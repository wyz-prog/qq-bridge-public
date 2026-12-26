/**
 * image-identity.js —— 图片身份指纹（2026-12-11）
 *
 * 为什么需要：她「看了图还是重复」的现场是同一张 48×48 小图被放大到 2048×2048 重发，
 * 字节完全不同（base64 变了）、描述措辞也不同（文本相似度实测只有 0.05~0.14，任何文本判重都拦不住），
 * 于是每发一次就被当成「新图」重新描述一遍、记忆里多一条相似的图。
 *
 * 正解是认**画面**而不是认字节/文字：解码后缩到 9×8 灰度做 dHash（64 位），
 * 汉明距离 ≤ 8 就算同一张图 —— 放大、重新编码、轻微压缩都能对上。
 *
 * 代价：纯本地 CPU（一张图约几毫秒到十几毫秒），不调用任何模型、不花 token。
 * 失败策略：解码不了就返回空串，调用方自动退回「按字节 hash 去重」，绝不阻断消息流。
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';

/** base64（不带 data: 前缀）→ 64 位 dHash 十六进制串；失败返回 ''。 */
export async function imagePHash(dataBase64) {
  const raw = String(dataBase64 || '');
  if (!raw) return '';
  try {
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) return '';
    const img = await loadImage(buf);
    const w = 9; const h = 8;
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let bits = '';
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w - 1; x += 1) {
        const i = (y * w + x) * 4;
        const j = (y * w + x + 1) * 4;
        // 亮度（Rec.601），相邻像素比大小 = dHash 的一位
        const a = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const b = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
        bits += a > b ? '1' : '0';
      }
    }
    let hex = '';
    for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex;
  } catch {
    return '';
  }
}

/** 两个 dHash 的汉明距离；任一侧为空返回 Infinity（= 不能判定相同）。 */
export function hashDistance(a, b) {
  const x = String(a || ''); const y = String(b || '');
  if (!x || !y || x.length !== y.length) return Infinity;
  let d = 0;
  for (let i = 0; i < x.length; i += 1) {
    let v = parseInt(x[i], 16) ^ parseInt(y[i], 16);
    while (v) { d += v & 1; v >>= 1; }
  }
  return d;
}

/** 判定「同一张图」的默认容差：64 位里差 12 位以内。放大/重压缩通常 0~2 位。 */
export const SAME_IMAGE_MAX_DISTANCE = 12;