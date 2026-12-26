// 表情包叠字（2026-10-27）—— 为什么必须自己做，而不是让画图模型写文字。
//
// ── 事故与结论 ───────────────────────────────────────────────────────────
// 第一次实测 qq_make_meme 时，prompt 里明确写了 `reads: "累了"`，出来的图上
// 写的是「菜子」。画图模型不是在"写字"，是在"画看起来像字的形状"——笔画是装饰，
// 不是语义。而中文表情包的灵魂恰好就是那两个字：「累了」「无语」「好耶」。
// 让模型来写，等于把梗交给一个不认识字的东西。
//
// 所以分工改成：
//   · 画图模型只负责**画面**，prompt 里明确要求 no text / no letters；
//   · 文字由本地 Canvas 用系统黑体合成，白字黑边、位置贴顶部、字号按宽度自适应。
//
// 这样「字」是确定的，风格还能统一（黑体粗字 + 粗黑描边，就是国内表情包的通用写法）。
//
// ── 依赖是可选增强 ───────────────────────────────────────────────────────
// @napi-rs/canvas 是预编译二进制（无 node-gyp）。万一某台机器装不上或加载失败，
// 这里一律返回 null，让调用方退回"纯图片表情"——**不能因为它挂了就造不出表情**。

import fs from 'node:fs';

let canvasMod = null;
let canvasLoadError = null;
let fontReady = false;

// 系统字体候选：黑体优先（表情包最常用的粗黑字），其次微软雅黑粗体。
// 用绝对路径注册，避免依赖 fontconfig 的字体发现机制（Windows 上不可靠）。
const FONT_CANDIDATES = [
  { path: 'C:/Windows/Fonts/simhei.ttf', family: 'MemeHei' },
  { path: 'C:/Windows/Fonts/msyhbd.ttc', family: 'MemeHei' },
  { path: 'C:/Windows/Fonts/msyh.ttc', family: 'MemeHei' }
];

async function loadCanvas() {
  if (canvasMod || canvasLoadError) return canvasMod;
  try {
    canvasMod = await import('@napi-rs/canvas');
    for (const f of FONT_CANDIDATES) {
      try {
        if (!fs.existsSync(f.path)) continue;
        canvasMod.GlobalFonts.registerFromPath(f.path, f.family);
        fontReady = true;
        break;
      } catch { /* 换下一个字体 */ }
    }
  } catch (error) {
    canvasLoadError = error;
    canvasMod = null;
  }
  return canvasMod;
}

/** 叠字能力是否可用（供启动时打一行日志，别让它在运行时静默降级）。 */
export async function captionAvailable() {
  const mod = await loadCanvas();
  return Boolean(mod && fontReady);
}

/**
 * 在图片顶部（或底部）叠一行大字。
 *
 * 排版规则照国内表情包的习惯来：
 * - 白字 + 粗黑描边（白底图上不放白字会糊，描边解决可读性）；
 * - 单行，超宽就缩字号，缩到下限还放不下就换两行；
 * - 顶部留 3% 边距，字不贴边；
 * - 最多 12 个字（再多就不像表情包，像台词）。
 *
 * @param {Buffer} buffer  原始图片字节
 * @param {string} text    要叠的字
 * @param {{position?: 'top'|'bottom'}} options
 * @returns {Promise<Buffer|null>} 合成后的 PNG；不可用时返回 null（调用方回退原图）
 */
export async function overlayCaption(buffer, text, options = {}) {
  const clean = String(text ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 12);
  if (!clean) return buffer;
  const mod = await loadCanvas();
  if (!mod || !fontReady) return null;
  const { createCanvas, loadImage } = mod;
  try {
    const img = await loadImage(buffer);
    const W = img.width;
    const H = img.height;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, W, H);

    const position = options.position === 'bottom' ? 'bottom' : 'top';
    const margin = Math.round(Math.min(W, H) * 0.03);
    // 字号：先按字数的平方根估一个，再按实测宽度收——避免四字和十字用同一个字号。
    let fontSize = Math.round(W / Math.max(3, clean.length + 0.6));
    fontSize = Math.min(fontSize, Math.round(H * 0.28));
    fontSize = Math.max(fontSize, Math.round(H * 0.10));

    const maxWidth = W - margin * 2;
    const setFont = (size) => { ctx.font = `bold ${size}px MemeHei`; };
    setFont(fontSize);
    let textW = ctx.measureText(clean).width;
    // 一行放不下就缩字号，缩到 9% 高度还不够时才折行。
    while (textW > maxWidth && fontSize > Math.round(H * 0.09)) {
      fontSize -= Math.max(2, Math.round(fontSize * 0.06));
      setFont(fontSize);
      textW = ctx.measureText(clean).width;
    }
    let lines = [clean];
    if (textW > maxWidth) {
      const half = Math.ceil(clean.length / 2);
      lines = [clean.slice(0, half), clean.slice(half)].filter(Boolean);
    }

    const lineHeight = Math.round(fontSize * 1.22);
    const blockH = lineHeight * lines.length;
    const startY = position === 'top'
      ? margin + fontSize * 0.95
      : H - margin - blockH + fontSize * 0.95;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.16));
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, i) => {
      const y = startY + i * lineHeight;
      ctx.strokeText(line, W / 2, y);
      ctx.fillText(line, W / 2, y);
    });
    return canvas.toBuffer('image/png');
  } catch {
    return null;
  }
}
