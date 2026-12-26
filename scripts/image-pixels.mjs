// 像素网格编码器 —— 让「物理上吃不下图片」的纯文本模型真正读到画面。
//
// 为什么不是「转述」：
//   转述 = 另一个视觉模型看完图，写一段散文「图里有一只猫在沙发上」，
//          文本模型只能信这句话，无法自己判断位置、比例、颜色、细节。
//   本编码 = 把原图降采样成亮度矩阵 + 每格颜色代号 + 色相/占比/纹理统计，
//          全是原始像素的量化值，没有任何语义结论。模型拿到的是数据，
//          它自己从数据里推出「上半部大面积蓝 = 天空、中间棕色矩形 = 房子」。
//          这是「看到」，只是传输通道换成了文字。
//
// 用法：
//   node scripts/image-pixels.mjs <图片路径> [--cols 32] [--rows auto]
//                                 [--region x0,y0,x1,y1]   // 0-1 归一化，局部放大
//                                 [--mode full|gray|color]
// 输出：纯文本，可直接塞进 prompt 或工具返回体。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadImage, createCanvas } from '@napi-rs/canvas';

// ── 色板：12 个色相族 + 亮度分档。代号是单字符，便于紧凑网格 ──────────────
// 选 12 族是因为人眼辨色大约这个粒度，再细模型也读不出来。
const HUES = [
  { code: 'r', name: '红', h: 0 },
  { code: 'o', name: '橙', h: 30 },
  { code: 'y', name: '黄', h: 55 },
  { code: 'l', name: '黄绿', h: 80 },
  { code: 'g', name: '绿', h: 120 },
  { code: 'c', name: '青', h: 175 },
  { code: 'b', name: '蓝', h: 215 },
  { code: 'i', name: '靛', h: 250 },
  { code: 'p', name: '紫', h: 285 },
  { code: 'm', name: '品红', h: 320 },
  { code: 'n', name: '棕', h: 20 },   // 低饱和的橙红，靠亮度/饱和区分
];

function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (mx === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, l };
}

/** 把像素归类成一个色相族代号 + 中文名。
 *  只分「族」，不吃深浅 —— 深浅由亮度网格单独承载，
 *  这样同一个代号在全图含义恒定，模型不会把「浅靛」和「靛」当成两种东西。 */
function classify(r, g, b) {
  const { h, s, l } = rgb2hsl(r, g, b);
  // 近白/近黑的「假彩色」：亮度极高且饱和不高，人眼看着就是白/浅灰，
  // 但 HSL 会把它算成某个色相（米白 #F5ECDC 会被算成橙色），必须单独拦。
  //
  // 但「低饱和」不等于「无色」（2026-11-17 实机反证）：
  //   深蓝灰布景 #4A5568 → h≈222、s≈0.169，人眼一眼就是「藏青/深蓝」，
  //   可统一用 s<0.18 会把整片背景压成 D=深灰。后果不是编码不好看，而是
  //   纯文本档明明拿到了数据、却永远推不出「背景是深蓝色」——实测它只能回
  //   「图例里没有蓝色，无法判断」，这不是它笨，是我们把信息抹掉了。
  // 所以饱和度下限按色温分档：冷色相（青/蓝/靛）低饱和仍保留「蓝味」，
  // 暖色相低饱和时人眼确实读成灰/棕，阈值不动。
  // 0.06 不是拍脑袋：实测这张图的布料是 #2D3135(s=0.082) / #636B74(s=0.079)，
  // 而真正的中性灰 s≈0.00~0.02（#808080 的 s 恰好为 0），中间留了 4 倍余量。
  // 中性灰 h 无定义（mx===mn 时 h=0，落进暖色档），s→0 仍会被拦，不会误判。
  const coolHue = h >= 185 && h <= 265;
  const satFloor = coolHue ? 0.06 : 0.18;
  const achromatic = s < satFloor || l < 0.05 || l > 0.94 || (l > 0.85 && s < 0.6) || (l < 0.12 && s < 0.7);
  if (achromatic) {
    if (l < 0.14) return { code: 'K', name: '黑', hex: hex(r, g, b) };
    if (l < 0.34) return { code: 'D', name: '深灰', hex: hex(r, g, b) };
    if (l < 0.62) return { code: 'G', name: '灰', hex: hex(r, g, b) };
    if (l < 0.86) return { code: 'A', name: '浅灰', hex: hex(r, g, b) };
    return { code: 'W', name: '白', hex: hex(r, g, b) };
  }
  // 暗橙 → 棕（人类认知里独立成一类，不属于橙）
  if (l < 0.42 && ((h >= 10 && h <= 45) || (h >= 340 && h <= 360))) {
    return { code: 'n', name: '棕', hex: hex(r, g, b) };
  }
  let best = HUES[0], bd = 999;
  for (const hue of HUES) {
    if (hue.code === 'n') continue;
    let d = Math.abs(h - hue.h);
    if (d > 180) d = 360 - d;
    if (d < bd) { bd = d; best = hue; }
  }
  return { code: best.code, name: best.name, hex: hex(r, g, b) };
}

const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();

// 亮度 → 单字符（0 最暗 9 最亮），用数字而非 ASCII 渐变，省得模型误读艺术字
const LUM = '0123456789';

export async function encodeImage(file, opts = {}) {
  const mode = opts.mode || 'full';
  let cols = Math.max(4, Math.min(200, parseInt(opts.cols ?? 48, 10) || 48));
  const regionArg = opts.region || '';
  const rowsArgRaw = opts.rows ?? 'auto';

  // 既能吃路径，也能直接吃字节：桥接手里是 message part 的 base64，
  // 走 Buffer 就不用为了看一眼图先落一个临时文件（省 IO，也不留垃圾）。
  let bytes;
  if (Buffer.isBuffer(file) || file instanceof Uint8Array) {
    bytes = Buffer.from(file);
    if (!bytes.length) throw new Error('图片字节为空');
  } else {
    if (!fs.existsSync(file)) { throw new Error(`找不到文件: ${file}`); }
    bytes = fs.readFileSync(file);
  }

  const img = await loadImage(bytes);
  const W = img.width, H = img.height;

  // 归一化区域裁剪（用于「放大看局部」）
  let rx0 = 0, ry0 = 0, rx1 = 1, ry1 = 1;
  if (regionArg) {
    const p = regionArg.split(',').map(Number);
    if (p.length === 4 && p.every((v) => Number.isFinite(v))) [rx0, ry0, rx1, ry1] = p;
  }
  const sx = Math.round(rx0 * W), sy = Math.round(ry0 * H);
  const sw = Math.max(1, Math.round((rx1 - rx0) * W));
  const sh = Math.max(1, Math.round((ry1 - ry0) * H));

  // 用 canvas 画到目标网格尺寸，让 GPU/矢量化重采样帮我们做面积平均（比手写双线性准）
  const aspect = sh / sw;
  // 终端字符高宽比约 2:1，按它折算行数，画面才不变形
  let rows = rowsArgRaw && rowsArgRaw !== 'auto'
    ? parseInt(rowsArgRaw, 10)
    : Math.max(4, Math.round(cols * aspect * 0.5));

  // 总格数封顶（2026-11-17）：现在要输出颜色/亮度/纹理三张网格，
  // 一张 1:2 的竖图按 48 列会算出 48 行 → 三张网格近万字符（实测最大 10634），
  // 比看图本身还贵，而且纯文本模型读 2000 多个格子反而抓不住重点。
  // 所以封 768 格（≈48×16），超出就**等比降列数**，不是砍行数——
  // 砍行数会破坏「1 格 ≈ 1:2 的视觉方块」这个比例，画面被压扁后模型会误判形状。
  const MAX_CELLS = 768;
  if (cols * rows > MAX_CELLS) {
    const k = Math.sqrt(MAX_CELLS / (cols * rows));
    cols = Math.max(8, Math.floor(cols * k));
    rows = Math.max(4, Math.round(cols * aspect * 0.5));
    while (cols * rows > MAX_CELLS && rows > 4) rows--;
  }
  rows = Math.max(3, Math.min(200, rows));

  // ── 关键：颜色取「块内众数」，不是均值 ───────────────────────────────
  // 均值会把「蓝发 + 白底」平均成灰蓝，模型据此判断就全错了。
  // 众数保留的是那块面积最大的真实颜色，才像人眼扫一眼得到的印象。
  // 亮度仍取均值（明暗本来就该平滑过渡）。
  const MAXSIDE = 1600;                       // 超大图先降，统计照样准，且不让主线程卡住
  const sc = Math.min(1, MAXSIDE / Math.max(W, H));
  const dW = Math.max(1, Math.round(W * sc)), dH = Math.max(1, Math.round(H * sc));
  const cvFull = createCanvas(dW, dH);
  const ctxFull = cvFull.getContext('2d');
  ctxFull.imageSmoothingEnabled = true;
  ctxFull.imageSmoothingQuality = 'high';
  ctxFull.drawImage(img, 0, 0, dW, dH);
  const full = ctxFull.getImageData(0, 0, dW, dH).data;

  const bx0 = Math.round(rx0 * dW), by0 = Math.round(ry0 * dH);
  const bw = Math.max(1, Math.round((rx1 - rx0) * dW)), bh = Math.max(1, Math.round((ry1 - ry0) * dH));
  const cw = bw / cols, chh = bh / rows;

  // 预先算一遍全图亮度：块内纹理要反复读邻域，逐次现算会慢一个量级。
  const LUMF = new Float32Array(dW * dH);
  for (let p = 0; p < dW * dH; p++) {
    const i = p * 4;
    LUMF[p] = (0.299 * full[i] + 0.587 * full[i + 1] + 0.114 * full[i + 2]) / 255;
  }

  /** 一块像素 → 众数色 + 平均感知亮度 + 纹理（边缘能量） */
  function blockStats(gx, gy) {
    const x0 = Math.floor(bx0 + gx * cw), x1 = Math.max(x0 + 1, Math.floor(bx0 + (gx + 1) * cw));
    const y0 = Math.floor(by0 + gy * chh), y1 = Math.max(y0 + 1, Math.floor(by0 + (gy + 1) * chh));
    const hist = new Map();
    let lumS = 0, n = 0;
    for (let y = y0; y < Math.min(dH, y1); y++) {
      for (let x = x0; x < Math.min(dW, x1); x++) {
        const i = (y * dW + x) * 4;
        const r = full[i], g = full[i + 1], b = full[i + 2];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3); // 5bit/通道
        let e = hist.get(key);
        if (!e) { e = { n: 0, r: 0, g: 0, b: 0 }; hist.set(key, e); }
        e.n++; e.r += r; e.g += g; e.b += b;
        lumS += LUMF[y * dW + x];
        n++;
      }
    }
    // 纹理 = 块内相邻像素亮度差的均值（边缘能量，0~255 尺度）。
    // 为什么要这一项（2026-11-17 实机反证）：只有颜色+亮度时，6 个橙色圆块
    // 会被判成「UI 图标网格」——因为纯色图标和实拍主体在色块层面长得一模一样。
    // 真正的区分信号是纹理：图标/表格底色是平坦的（≈0~5），
    // 毛发、布纹、树叶、皮肤都明显粗糙（十几到上百）。有了它模型才分得清
    // 「这张是照片」还是「这张是界面截图」。
    let tex = 0;
    if (x1 - x0 > 1 && y1 - y0 > 1) {
      let tS = 0, tN = 0;
      const xe = Math.min(dW, x1), ye = Math.min(dH, y1);
      for (let y = y0; y < ye; y++) {
        for (let x = x0; x < xe; x++) {
          const c = LUMF[y * dW + x];
          if (x + 1 < xe) { tS += Math.abs(LUMF[y * dW + x + 1] - c); tN++; }
          if (y + 1 < ye) { tS += Math.abs(LUMF[(y + 1) * dW + x] - c); tN++; }
        }
      }
      tex = tN ? (tS / tN) * 255 : 0;
    }
    if (!n) return { r: 0, g: 0, b: 0, lum: 0, tex: 0 };
    let top = null;
    for (const e of hist.values()) if (!top || e.n > top.n) top = e;
    return { r: top.r / top.n, g: top.g / top.n, b: top.b / top.n, lum: lumS / n, tex };
  }

  // ── 逐格归类 ──────────────────────────────────────────────────────────
  const cells = [];           // { r,g,b, code, name, hex, lum }
  const legend = new Map();   // code -> { name, hex, n }
  let lumSum = 0;

  for (let y = 0; y < rows; y++) {
    const row = [];
    for (let x = 0; x < cols; x++) {
      const s2 = blockStats(x, y);
      const c = classify(s2.r, s2.g, s2.b);
      const lum = Math.max(0, Math.min(9, Math.round(s2.lum * 9)));
      lumSum += s2.lum;
      const cell = { r: s2.r, g: s2.g, b: s2.b, ...c, lum, tex: s2.tex };
      row.push(cell);
      const e = legend.get(c.code) || { name: c.name, hex: c.hex, n: 0 };
      e.n++; legend.set(c.code, e);
    }
    cells.push(row);
  }

  const total = cols * rows;
  const avgL = lumSum / total;

  // ── 纹理：相邻格的 RGB 均方差。高 = 细节密集（人脸/文字/草丛），低 = 平坦（天空/墙面）
  let diff = 0, dn = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const a = cells[y][x];
    if (x + 1 < cols) { const b = cells[y][x + 1]; diff += Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b); dn++; }
    if (y + 1 < rows) { const b = cells[y + 1][x]; diff += Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b); dn++; }
  }
  const texture = dn ? diff / dn / 3 : 0;
  const texLabel = texture < 8 ? '极平坦' : texture < 20 ? '平坦' : texture < 45 ? '中等' : texture < 80 ? '细密' : '极密集';

  // ── 输出 ─────────────────────────────────────────────────────────────
  const out = [];
  // 第一句必须消歧：网格是「整张图的采样」，不是「图里的内容单元」。
  // 少了这句，实测 glm-4-flash 会把 48×16 当成「768 个内容小格」。
  out.push('【说明】这是整张图片的采样数据，不是元素清单：网格里每个字符 = 原图的一小块区域，格子越密看越细；整张图就这一个网格。');
  const regionNote = regionArg ? ` 区域[${(rx0 * 100).toFixed(0)}%,${(ry0 * 100).toFixed(0)}% → ${(rx1 * 100).toFixed(0)}%,${(ry1 * 100).toFixed(0)}%]` : '';
  out.push(`[图像] ${W}×${H}px${regionNote} 网格 ${cols}列×${rows}行（每格约 ${Math.round(sw / cols)}×${Math.round(sh / rows)}px）`);
  const shares = [...legend.entries()]
    .map(([code, v]) => ({ code, name: v.name, hex: v.hex, pct: (v.n / total) * 100 }))
    .sort((a, b) => b.pct - a.pct)
    .filter((v) => v.pct >= 1);
  out.push(`[整体] 平均亮度 ${avgL.toFixed(2)}（0黑-1白） 纹理 ${texLabel}(${texture.toFixed(1)}) 主色 ${shares[0] ? shares[0].name + ' ' + shares[0].pct.toFixed(0) + '%' : '-'}`);
  out.push('[占比] ' + shares.map((s) => `${s.code}=${s.name} ${s.pct.toFixed(0)}%`).join(' | '));
  // 众数取样的固有代价：一个格子里若细密元素（文字/线条/小图标）不占多数，
  // 取到的就是底色 —— 于是「400×300 的 12 行正文截图」会报成 W=白 100%，
  // 模型据此只能说「这是一张白纸」。实测确认（2026-11-17）。纹理能救：
  // 底色平坦、文字区粗糙，两者一起看才不会被主色骗过去。
  const allTex = cells.flat().map((c) => c.tex);
  const roughPct = (allTex.filter((t) => t >= 15).length / (allTex.length || 1)) * 100;
  const domPct = shares[0]?.pct ?? 0;
  if (domPct >= 95 && roughPct >= 12) {
    out.push(`[警告] 主色占了 ${domPct.toFixed(0)}%，却有 ${roughPct.toFixed(0)}% 的格子明显粗糙 —— 图里有细密元素（文字/线条/小图案）被「块内众数」抹平了：每格只取面积最大的那个颜色，细元素占比不够就取不到。颜色网格里看不见它们，纹理网格里才看得出来。别因为主色单一就断定这图是空白。`);
  }
  out.push('[图例] ' + [...legend.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .map(([code, v]) => `${code}=${v.name}(${v.hex})`).join(' '));

  // ── 结构检测：周期重复 + 分隔带 ────────────────────────────────────────
  // 纯数学统计，不含任何语义判断。作用是把「这张图是几宫格拼图」这个
  // 模型容易数错的事实直接算出来，省得它瞎套模板（实测 glm-4-flash 会把
  // 48×16 的采样网格误当成 768 个内容小格）。
  function periodOf(axis) {
    const n = axis === 'x' ? cols : rows;
    const m = axis === 'x' ? rows : cols;
    const lim = Math.floor(n / 2);
    for (let k = 2; k <= lim; k++) {
      let same = 0, tot = 0;
      for (let a = 0; a < m; a++) {
        for (let b = 0; b + k < n; b++) {
          const c1 = axis === 'x' ? cells[a][b] : cells[b][a];
          const c2 = axis === 'x' ? cells[a][b + k] : cells[b + k][a];
          tot++;
          if (c1.code === c2.code) same++;
        }
      }
      if (tot && same / tot >= 0.90) return { k, score: same / tot };
    }
    return null;
  }
  const px2 = periodOf('x');
  const py2 = periodOf('y');

  const struct = [];
  if (px2) struct.push(`横向每 ${px2.k} 格重复一次（相似度 ${(px2.score * 100).toFixed(0)}%），即横向 ${Math.round(cols / px2.k)} 段`);
  if (py2) struct.push(`纵向每 ${py2.k} 格重复一次（相似度 ${(py2.score * 100).toFixed(0)}%），即纵向 ${Math.round(rows / py2.k)} 段`);
  if (struct.length) out.push('[结构] ' + struct.join('；') + ' → 原图很可能是内容相近的多格拼图');
  else out.push('[结构] 未检测到严格周期重复（单幅图，或宫格宽度除不尽当前格数）。若你怀疑是多格拼图但上面没检测出来，换 cols=48 / 60 / 64 重扫一次——周期必须整除格数才对得齐。');

  // 纯白行/列 = 分隔留白（100% 同色才算，不做猜测）
  const whiteRows = [], whiteCols = [];
  for (let y = 0; y < rows; y++) if (cells[y].every((c) => c.code === 'W')) whiteRows.push(y);
  for (let x = 0; x < cols; x++) { let ok = true; for (let y = 0; y < rows; y++) if (cells[y][x].code !== 'W') { ok = false; break; } if (ok) whiteCols.push(x); }
  const spans = (arr) => {
    const r = []; let s = null, p = null;
    for (const v of arr) { if (s === null) { s = p = v; } else if (v === p + 1) p = v; else { r.push([s, p]); s = p = v; } }
    if (s !== null) r.push([s, p]);
    return r.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
  };
  if (whiteRows.length) out.push(`[纯白行] ${spans(whiteRows)}（这些行整行都是白，是内容之间的留白）`);
  if (whiteCols.length) out.push(`[纯白列] ${spans(whiteCols)}`);

  // ── 细白线检测：回原始像素做，不在网格层做 ──────────────────────────────
  // 病灶（2026-11-17 实机反证）：6 宫格之间的分隔线只有 2~3px，落到 48 列网格里
  // 每格约 15px，众数取样必然取到旁边那一大片内容色 → 整条白线在网格里彻底消失。
  // 后果很具体：模型看到「内部没有纯白竖线」就答「只有 1 列」，把 3 栏看成 1 栏。
  // 所以这一项绕过网格，直接扫降采样后的像素：
  //   某列/行 ≥92% 的像素近白（RGB 三通道都 >232，容得下 JPEG 振铃）→ 记为亮线；
  //   合并连续段，**只报宽度 ≤6px 的细线** —— 宽的白区域是留白，
  //   网格里的 W 已经看得见，再报一遍只是噪音。
  // 报的是「哪一条线在哪个位置」，不是「这图是什么」；结论仍旧由模型自己下。
  const NEAR_WHITE = 232;
  function hairlineRuns(isX) {
    const n = isX ? bw : bh, other = isX ? bh : bw;
    const on = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      let cnt = 0;
      for (let j = 0; j < other; j++) {
        const px = isX ? bx0 + k : bx0 + j;
        const py = isX ? by0 + j : by0 + k;
        if (px >= dW || py >= dH) continue;
        const i = (py * dW + px) * 4;
        if (full[i] > NEAR_WHITE && full[i + 1] > NEAR_WHITE && full[i + 2] > NEAR_WHITE) cnt++;
      }
      if (cnt / other >= 0.92) on[k] = 1;
    }
    const runs = []; let s = -1;
    for (let k = 0; k <= n; k++) {
      const v = k < n && on[k];
      if (v && s < 0) s = k;
      else if (!v && s >= 0) { runs.push([s, k - 1]); s = -1; }
    }
    return runs.filter(([a, b]) => b - a + 1 <= 6);
  }
  const cellOf = (px, base, size) => {
    const v = Math.round((px - base) / size);
    return Math.max(0, Math.min(999, v));
  };
  const thinX = hairlineRuns(true).map(([a, b]) => ({ gx: Math.min(cols - 1, cellOf((a + b) / 2, bx0, cw)), w: b - a + 1, px: Math.round(bx0 + (a + b) / 2) }));
  const thinY = hairlineRuns(false).map(([a, b]) => ({ gy: Math.min(rows - 1, cellOf((a + b) / 2, by0, chh)), w: b - a + 1, px: Math.round(by0 + (a + b) / 2) }));
  const uniq = (arr, key) => { const seen = new Set(); return arr.filter((o) => (seen.has(o[key]) ? false : (seen.add(o[key]), true))); };
  const tX = uniq(thinX, 'gx'), tY = uniq(thinY, 'gy');
  // 条数多到一定程度就不是「版面分隔线」了 —— 那是文字行距、表格格线一类的
  // 规则缝隙（实测：一张 400×300 的 12 行正文截图，竖细线能检出 31 条）。
  // 这时列具体位置只会把模型带偏，如实报数量并点明性质就够了。
  const fmt = (arr, k) => (arr.length > 8
    ? `${arr.length} 条（数量太多，多半是文字行距/表格格线这类规则缝隙，不是版面分隔线；别据此数栏数）`
    : `${arr.map((o) => o[k]).join(',')}（各 ${arr.map((o) => o.w + 'px').slice(0, 6).join('/')}，原图坐标 ${arr.map((o) => o.px).slice(0, 8).join('/')}）`);
  if (tX.length) out.push(`[细白竖线] 网格列 ${fmt(tX, 'gx')} —— 这些列各有一条 2~4px 的白线（在颜色网格里看不见，格子太粗会取到旁边的内容色）。竖向若有 2 条以上且间距均匀，通常意味着画面被切成多个竖栏。`);
  if (tY.length) out.push(`[细白横线] 网格行 ${fmt(tY, 'gy')} —— 这些行各有一条 2~4px 的白线。横向若有 2 条以上且间距均匀，通常意味着画面被切成多个横行。`);

  // 网格坐标尺，帮模型定位
  const ruler = '    ' + Array.from({ length: cols }, (_, i) => (i % 10 === 0 ? String(i / 10) : ' ')).join('');

  if (mode === 'full' || mode === 'color') {
    out.push('');
    out.push(`[颜色网格 ${cols}×${rows}] 每字符=一格颜色代号，行从上到下(y=0→${rows - 1})，列从左到右(x=0→${cols - 1})`);
    out.push(ruler);
    for (let y = 0; y < rows; y++) {
      out.push(String(y).padStart(3, ' ') + ' ' + cells[y].map((c) => c.code).join(''));
    }
  }

  if (mode === 'full' || mode === 'gray') {
    out.push('');
    out.push(`[亮度网格 ${cols}×${rows}] 0=最暗 9=最亮，用于看形状与明暗关系`);
    out.push(ruler);
    for (let y = 0; y < rows; y++) {
      out.push(String(y).padStart(3, ' ') + ' ' + cells[y].map((c) => LUM[c.lum]).join(''));
    }
  }

  // ── 纹理网格：每格的「粗糙程度」────────────────────────────────────────
  // 0=完全平坦（纯色块：图标、表格底色、天空）、9=极粗糙（毛发/布纹/树叶/文字密排）。
  // 为什么非要有这一张（2026-11-17 实机反证）：只看颜色+亮度时，
  // 「贴上去的橙色 UI 图标」和「一只橘猫」在数据里长得一模一样，
  // 模型于是把这 6 宫格照片判成「2×3 图标卡片网格 / 信息图」。
  // 纹理是唯一能拆开这两者的信号：图标≈0~3，毛发十几到几十。
  if (mode === 'full' && cols <= 64) {
    // 标尺用固定 30 而不是自适应：自适应会把 95% 的格子挤到 5~9 档
    // （实测 P95 只有 11，均值 5.7 被映射成"中等粗糙"，全图看起来一样糙），
    // 反而抹掉层次；固定刻度不同图之间还能横向比较。
    // 30 这个数来自实测量级：图标/表格底 0~3、缩略图里的毛发 10~21、
    // 树叶/密排文字 40+（超过 30 一律算 9，那种图本来就"哪都糙"，不需要再细）。
    // 全白的文档截图 P95 可能只有 1~2，固定标尺下自然落在 0~1 档，正是该有的结果。
    const scale = 30;
    const texCell = (t) => LUM[Math.max(0, Math.min(9, Math.round(Math.min(1, t / scale) * 9)))];
    const flatN = allTex.filter((t) => t < 5).length;
    const midN = allTex.filter((t) => t >= 5 && t < 15).length;
    const roughN = allTex.filter((t) => t >= 15).length;
    const tot = allTex.length || 1;
    out.push('');
    out.push(`[纹理分布] 平坦(<5) ${(flatN / tot * 100).toFixed(0)}% | 轻(5-15) ${(midN / tot * 100).toFixed(0)}% | 粗(≥15) ${(roughN / tot * 100).toFixed(0)}%｜最大 ${Math.max(...allTex).toFixed(1)} 均值 ${(allTex.reduce((a, b) => a + b, 0) / tot).toFixed(1)}（0~255 尺度，格内相邻像素亮度差；实拍照片通常有大片 ≥10 的区域，界面截图/图表几乎全 <5）`);
    out.push(`[纹理网格 ${cols}×${rows}] 0=完全平坦（纯色块/图标/表格底） 9=极粗糙（毛发/布纹/树叶/密排文字）｜本图标尺：${scale.toFixed(0)}→9 档——和上面【颜色网格】同一坐标`);
    out.push(ruler);
    for (let y = 0; y < rows; y++) {
      out.push(String(y).padStart(3, ' ') + ' ' + cells[y].map((c) => texCell(c.tex)).join(''));
    }
  }

  // 局部色块：把网格按 4×3 分成 12 个大区，给每区主色 + 平均亮度 + 纹理
  // —— 让模型不必自己数格子也能抓住布局，但仍不给语义结论
  out.push('');
  out.push('[分区概览 4列×3行] 每区: 主色 占比 / 平均亮度 / 纹理');
  const bxc = Math.ceil(cols / 4), byr = Math.ceil(rows / 3);
  for (let by = 0; by < 3; by++) {
    const line = [];
    for (let bx = 0; bx < 4; bx++) {
      const cnt = new Map(); let ls = 0, n = 0, df = 0, dn2 = 0;
      for (let y = by * byr; y < Math.min(rows, (by + 1) * byr); y++) {
        for (let x = bx * bxc; x < Math.min(cols, (bx + 1) * bxc); x++) {
          const c = cells[y][x];
          cnt.set(c.name, (cnt.get(c.name) || 0) + 1);
          ls += c.lum / 9; n++;
          const nb = cells[y][Math.min(cols - 1, x + 1)];
          df += Math.abs(c.r - nb.r) + Math.abs(c.g - nb.g) + Math.abs(c.b - nb.b); dn2++;
        }
      }
      const top = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0];
      const pct = top ? ((top[1] / Math.max(1, n)) * 100).toFixed(0) : '0';
      line.push(`[${bx},${by}] ${top ? top[0] : '-'}${pct}% 亮${(ls / Math.max(1, n)).toFixed(1)} 纹${(df / Math.max(1, dn2) / 3).toFixed(0)}`);
    }
    out.push(line.join('  '));
  }

  const text = out.join('\n');
  const ascii = (text.match(/[\x00-\x7F]/g) || []).length;
  const cjk = text.length - ascii;
  return {
    text,
    meta: { width: W, height: H, cols, rows, chars: text.length, tokens: Math.round(cjk + ascii * 0.32) },
  };
}

// ── CLI 包装 ──────────────────────────────────────────────────────────
async function main() {
  const argv = process.argv.slice(2);
  const file = argv[0];
  if (!file) {
    console.error('用法: node scripts/image-pixels.mjs <图片路径> [--cols 32] [--rows auto] [--region x0,y0,x1,y1] [--mode full|gray|color]');
    process.exit(2);
  }
  const arg = (k, d) => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : d; };
  const r = await encodeImage(file, {
    cols: arg('--cols', '48'),
    rows: arg('--rows', 'auto'),
    region: arg('--region', ''),
    mode: arg('--mode', 'full'),
  });
  console.log(r.text);
  console.error(`\n[估算] ${r.meta.chars} 字符 ≈ ${r.meta.tokens} tokens`);
}

const isCLI = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCLI) main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
