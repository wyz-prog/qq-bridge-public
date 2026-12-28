// 媒体归一化：把「QQ 给我们的原始图片」压成「DSH 与模型真能吃下的形状」。
//
// ── 为什么需要这一层（2026-10-18 审计结论，见 docs/audits/AUDIT_2026-10-18_MEDIA_AND_WATERMARK.md）
//
// ① 体积悬崖：DSH 的 MCP 图片入口会用正则校验 base64
//    （dsh-mcp-client 的 CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:…)?$/）。
//    这条正则在长输入上会压爆 V8 的 regexp 回溯栈，实测：
//        base64 ≥ 4,474,880 字符（原始字节 ≥ 3.20 MiB）→ RangeError: Maximum call stack size exceeded
//    而 DSH 把这个异常原样降级成 `[image unavailable: image/gif; Maximum call stack size exceeded; …]`
//    —— 模型只看到一行错误，图一个字节都没进上下文。
//    桥接侧的抓取上限（socialV2.media.maxBytes，默认 8 MiB）远在这条线之上，
//    于是「3.2–8 MiB 的图」就成了「桥接认为合法、DSH 必然拒绝」的死区。
//
// ② 动图变单帧：DSH 的 canPassThroughNormalization() 显式排除 image/gif，
//    一律交给 sharp 归一化，而 sharp 默认只解 page 0 —— 一张 48 帧、4.8 MB 的动图，
//    模型最终只看到「第 1 帧压成的 12 KB 静态 JPEG」，而且上下文里没有任何「这是动图」的提示。
//    模型于是只能瞎猜（实测会话里它连着两次给出的解释都是错的）。
//
// ── 本模块的取舍
//
// · **只动喂给模型的那一份**。收集表情（add_custom_face）必须用原始字节，
//   所以归一化只接在 fetchMediaData / resolveMediaList / sticker-image 这些「给模型看」的出口，
//   不去改 fetchOneBotImage / fetchFaceMedia 的返回值。
// · **动图抽帧拼图**而不是发多张图：一条消息 5 张图 = 5 次 DSH admission + 5 份 token，
//   而 3×2 拼图信息密度更高、只算一张图（实测 4.83 MB / 200 帧 → 92 KB / 269 ms）。
// · **能不动就不动**：小图（≤ maxModelBytes 且长边够小）原样放行，零延迟。
// · **ffmpeg 缺失也不硬塞**：超线又压不动的，宁可回一句「太大，看不了」，也不发注定被 DSH 丢掉
//   的字节（那样模型只会看到一行看不懂的错误）。
//
// 依赖：只用 node 内置 + voice-core 的 resolveFfmpeg（ffmpeg 定位的唯一实现）。
// 子进程一律 `stdio: 'ignore'` + 写文件：受限沙箱里 pipe 会 EPERM（见 voice-core.js 开头的说明）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveFfmpeg } from './voice-core.js';

/** 默认值集中一处，bridge.js 只做 config 覆盖（见 modelMediaLimits）。 */
export const MEDIA_DEFAULTS = Object.freeze({
  // 交给 DSH 的单张图片原始字节上限。DSH 的炸栈线是 ≈3.20 MiB，
  // 这里取 1 MiB：留 3 倍余量，顺带把 token 成本压一个数量级（1 MiB 图 ≈ 1.33 MB base64）。
  maxModelBytes: 1024 * 1024,
  // 长边上限：手机直出 4000×3000 缩到 1280 后约 150–250 KB，肉眼描述完全够用。
  maxLongEdge: 1280,
  // 动图抽几帧：6 帧正好 3×2，超过 9 帧拼图会小到看不清单帧。
  gifFrames: 6,
  // 每一格的目标宽度（px）：240 一格，3×2 拼图约 736×492，实测 92 KB。
  gifTile: 240,
  // 单张 ffmpeg 调用的硬超时。实测 200 帧 GIF 拼图 269 ms、4K 重编码 < 1 s，25 s 是兜底。
  timeoutMs: 25000
});

/** 硬上限：不管 config 怎么写，都不允许超过 DSH 的实测炸栈线下沿。 */
const HARD_MAX_MODEL_BYTES = Math.floor(3.0 * 1024 * 1024);

// 小图放大（2026-11-29 实测加的这一层）：
// 500×375 的转发小图喂给视觉模型，远处/被遮挡的人直接看不见（4 人只数出 3 人）；
// 同一张图放大到长边 2000 后，那个远处的人就认出来了，涂鸦小字也能逐字读出。
// 所以长边 < 640 的小图先放大到 2048 再送——信息没变多，但编码器采样够充分。
// 下限 32（2026-12-11 下调，原 200）：用户实测「太小像素的图看不到」——
//   发来的 48×48 表情包、78×82 小图此前被 200 下限挡在原样放行，视觉编码器采样不足直接看不清。
//   社区查证（Real-ESRGAN / sharp Lanczos3）：小图推理前放大是主流正确做法，本地已有 ffmpeg+lanczos
//   放大层，只需放开下限，不自造超分轮子。真正的极小占位图（<32px，如 1×1、16×16 像素占位）
//   仍原样放行，不浪费 token。
//   注意：这只解决「采样不足」这一层。48px 本身信息量有限，放大只是让编码器读得更充分，
//   不会凭空长出细节；若图本身糊到看不出内容，放大也救不回——那要看识图档是否真能看。
// 只在「原本就小得看不清」时触发，正常手机图（≥640）完全不受影响，不多花一次 ffmpeg。
const UPSCALE_BELOW_EDGE = 640;
const UPSCALE_MIN_EDGE = 32;
const UPSCALE_TARGET_EDGE = 2048;

// ── 格式探测（纯函数，可单测） ────────────────────────────────────────────

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

/** GIF 子块链跳过：每个子块首字节是长度，0 结束。返回新游标（越界返回 -1）。 */
function skipGifSubBlocks(buf, pos) {
  let p = pos;
  let guard = 0;
  while (p < buf.length) {
    const size = buf[p];
    p += 1;
    if (size === 0) return p;
    p += size;
    if (++guard > 1_000_000) return -1;
  }
  return -1;
}

/**
 * 解析 GIF 的帧数与总时长（以及是否有透明帧）。
 *
 * 为什么不直接问 ffprobe：a) ffmpeg 可能没装，而「这是动图，N 帧」这句话就算没 ffmpeg
 * 也要能告诉模型；b) 每次看图都 spawn 一次 ffprobe 是白花的时间（这里纯内存解析）。
 * GIF 的块结构很实在：0x2C = 图像描述符（一帧），0x21 0xF9 = 图形控制扩展（带 delay）。
 */
function parseGif(buf) {
  if (buf.length < 13) return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let pos = 13;
  if (packed & 0x80) pos += 3 * (2 << (packed & 0x07)); // 全局颜色表
  let frames = 0;
  let durationCs = 0;
  let alpha = false;
  let delayCs = 0;
  let guard = 0;
  while (pos >= 0 && pos < buf.length) {
    if (++guard > 5_000_000) break;
    const block = buf[pos];
    pos += 1;
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      if (pos >= buf.length) break;
      const label = buf[pos];
      pos += 1;
      if (label === 0xf9 && pos + 4 <= buf.length) {
        // 块长(1) 打包位(1) delay(2) 透明色索引(1) 终结符(1)
        const size = buf[pos];
        if (size >= 4 && pos + 4 < buf.length) {
          const gcePacked = buf[pos + 1];
          delayCs = buf.readUInt16LE(pos + 2);
          if (gcePacked & 0x01) alpha = true;
        }
      }
      pos = skipGifSubBlocks(buf, pos);
      continue;
    }
    if (block === 0x2c) {
      if (pos + 9 > buf.length) break;
      const descPacked = buf[pos + 8];
      pos += 9;
      if (descPacked & 0x80) pos += 3 * (2 << (descPacked & 0x07)); // 局部颜色表
      pos += 1; // LZW 最小码长
      pos = skipGifSubBlocks(buf, pos);
      frames += 1;
      durationCs += delayCs || 0;
      delayCs = 0;
      continue;
    }
    break; // 解析不了就别硬猜
  }
  return {
    width,
    height,
    frames: Math.max(1, frames),
    durationMs: durationCs > 0 ? durationCs * 10 : 0,
    alpha
  };
}

/** WebP：解析尺寸，并识别动图（ANIM 块 / ANMF 帧块）。 */
function parseWebp(buf) {
  if (buf.length < 30) return null;
  const fourcc = buf.toString('ascii', 12, 16);
  let width = 0;
  let height = 0;
  if (fourcc === 'VP8X') {
    width = 1 + buf[24] + (buf[25] << 8) + (buf[26] << 16);
    height = 1 + buf[27] + (buf[28] << 8) + (buf[29] << 16);
  } else if (fourcc === 'VP8L') {
    const b = [buf[21], buf[22], buf[23], buf[24]];
    width = 1 + (((b[1] & 0x3f) << 8) | b[0]);
    height = 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6));
  } else if (fourcc === 'VP8 ') {
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else {
    return null;
  }
  // 动图：RIFF 里出现 ANIM（动画头）与若干个 ANMF（帧）。只数块头，不解析负载。
  let frames = 0;
  let pos = 12;
  let guard = 0;
  while (pos + 8 <= buf.length && ++guard < 1_000_000) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'ANMF') frames += 1;
    pos += 8 + size + (size & 1);
  }
  const alpha = fourcc === 'VP8X' ? (buf[20] & 0x10) !== 0 : true;
  return { width, height, frames: Math.max(1, frames), durationMs: 0, alpha };
}

function parsePng(buf) {
  if (buf.length < 26) return null;
  const colorType = buf[25];
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    frames: 1,
    durationMs: 0,
    alpha: colorType === 4 || colorType === 6
  };
}

function parseJpeg(buf) {
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue; }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) return null;
    // SOF0–SOF15（排除 DHT C4 / JPG C8 / DAC CC）
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5), frames: 1, durationMs: 0, alpha: false };
    }
    offset += 2 + len;
  }
  return null;
}

/**
 * 从字节里认出格式/尺寸/帧数。
 *
 * @returns null（认不出）或
 *   { format:'gif'|'png'|'jpeg'|'webp', width, height, frames, durationMs, animated, alpha }
 */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  let format = null;
  let parsed = null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    format = 'png'; parsed = parsePng(buf);
  } else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    format = 'jpeg'; parsed = parseJpeg(buf);
  } else if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
    format = 'gif'; parsed = parseGif(buf);
  } else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    format = 'webp'; parsed = parseWebp(buf);
  }
  if (!parsed || !parsed.width || !parsed.height) return null;
  return {
    format,
    width: parsed.width,
    height: parsed.height,
    frames: Math.max(1, parsed.frames || 1),
    durationMs: parsed.durationMs || 0,
    animated: (parsed.frames || 1) > 1,
    alpha: !!parsed.alpha
  };
}

// ── 决策（纯函数，可单测） ────────────────────────────────────────────────

/**
 * 要不要动这张图？返回 null = 原样放行。
 *
 * @param info sniffImage() 的结果（null 表示认不出 → 一律放行，交给下游）
 * @param bytes 原始字节数
 * @param limits 归一化上限
 */
export function planNormalization(info, bytes, limits = {}) {
  const maxBytes = clampInt(limits.maxModelBytes, 64 * 1024, HARD_MAX_MODEL_BYTES, MEDIA_DEFAULTS.maxModelBytes);
  const maxLongEdge = clampInt(limits.maxLongEdge, 256, 2048, MEDIA_DEFAULTS.maxLongEdge);
  if (!info) {
    // 认不出的格式：能放就放（下游 mimeFromBuffer 会兜底），太大就拒绝——绝不硬塞。
    return bytes > maxBytes ? { action: 'reject', reason: `未知图片格式且 ${bytes} 字节超过上限` } : null;
  }
  if (info.animated) {
    return { action: 'animate', maxBytes, maxLongEdge };
  }
  const longEdge = Math.max(info.width, info.height);
  if (bytes <= maxBytes && longEdge <= maxLongEdge) {
    // 小图先放大再看：长边太短时视觉编码器采样不足，远处的人/小字直接丢失。
    if (longEdge >= UPSCALE_MIN_EDGE && longEdge < UPSCALE_BELOW_EDGE && limits.upscale !== false) {
      return { action: 'upscale', maxBytes, maxLongEdge, bytes, longEdge, targetEdge: Math.min(maxLongEdge, UPSCALE_TARGET_EDGE) };
    }
    return null;
  }
  return { action: 'shrink', maxBytes, maxLongEdge, bytes, longEdge };
}

/** 动图拼图布局：帧数 → { cols, rows, fps, sampleFrames }。纯函数。 */
export function planAnimation(info, limits = {}) {
  const wanted = clampInt(limits.gifFrames, 2, 12, MEDIA_DEFAULTS.gifFrames);
  const frames = Math.max(1, info?.frames || 1);
  // 帧比想要的多才有意思抽帧；帧本来就少就全用上（不重复填充没信息量的格子）。
  const sample = Math.min(wanted, frames);
  // 布局偏好：6→3×2、9→3×3、8→4×2（都填满），其余按接近正方形算。
  const layout = { 2: [2, 1], 3: [3, 1], 4: [2, 2], 5: [3, 2], 6: [3, 2], 7: [4, 2], 8: [4, 2], 9: [3, 3], 10: [5, 2], 11: [4, 3], 12: [4, 3] }[sample]
    ?? [Math.ceil(Math.sqrt(sample)), Math.ceil(sample / Math.ceil(Math.sqrt(sample)))];
  const [cols, rows] = layout;
  // fps 必须让 ffmpeg 恰好产出 sample 帧；时长未知时按每帧 100 ms 估（QQ 表情的常见默认）。
  const durationMs = info?.durationMs > 0 ? info.durationMs : frames * 100;
  const seconds = Math.max(0.05, durationMs / 1000);
  const fps = Math.min(30, Math.max(0.05, Number((sample / seconds).toFixed(4))));
  return { cols, rows, fps, sampleFrames: sample, totalFrames: frames, durationMs };
}

// ── ffmpeg 调用 ──────────────────────────────────────────────────────────

/**
 * 跑一次 ffmpeg：输入/输出都走文件，stdio 全 ignore。
 *
 * 为什么不用管道：受限沙箱里 `spawn` + stdio:'pipe' 会直接 EPERM（voice-core.js 开头有同样记录）。
 * 代价是拿不到 ffmpeg 的 stderr —— 所以调用方只报「退出码 + 动作名」，不假装能诊断具体原因。
 */
function runFfmpeg(ffmpeg, args, { timeoutMs = MEDIA_DEFAULTS.timeoutMs } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpeg, args, { windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      resolve({ ok: false, error: `ffmpeg 启动失败：${error?.message ?? error}` });
      return;
    }
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      settle({ ok: false, error: `ffmpeg 超时（${Math.round(timeoutMs / 1000)}s）` });
    }, timeoutMs);
    child.on('error', (error) => settle({
      ok: false,
      error: error?.code === 'ENOENT'
        ? '找不到 ffmpeg（设置 FFMPEG_PATH 或 config.json 的 socialV2.voice.ffmpegPath）'
        : `ffmpeg 不可用：${error?.message ?? error}`
    }));
    child.on('close', (code) => settle(code === 0 ? { ok: true } : { ok: false, error: `ffmpeg 退出码 ${code}` }));
  });
}

function makeTempWorkspace(tmpDir) {
  const base = tmpDir ? path.resolve(tmpDir) : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'qqb-media-'));
}

function cleanupWorkspace(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

/** 按扩展名挑输出容器：有 alpha 用 PNG（保透明），否则 JPEG（体积小得多）。 */
function pickOutputExt(info) {
  return info?.alpha ? '.png' : '.jpg';
}

// ── 拼图标注（帧号） ──────────────────────────────────────────────────────
//
// 为什么标帧号：不标的话模型只能说「图里她抬了两次手」，标了才能说「第 4 格才抬手」，
// 时间顺序有锚点。**不标时间**：GIF 首帧 delay 经常是异常值（实测一张 7 帧图首帧就占 1.0s），
// 标出来的「#1 1.0s」会让人误判节奏；总时长写进 note 由模型自己按格数换算更诚实。

// 候选字体按平台现算（不是在模块加载时定死）：测试要能模拟「这台机器没字体」。
function labelFontCandidates() {
  if (process.platform === 'win32') {
    const win = process.env.WINDIR || 'C:\\Windows';
    return ['msyhbd.ttc', 'msyh.ttc', 'simhei.ttf', 'arialbd.ttf'].map((name) => path.join(win, 'Fonts', name));
  }
  if (process.platform === 'darwin') {
    return ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Helvetica.ttc'];
  }
  return [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
  ];
}

let labelFontCache;

/**
 * 找一款能渲染标注的字体，找不到返回 null（= 不标注，只改 note 文字）。
 *
 * 容错优先：标注是锦上添花，字体缺失/权限不足/路径异常都不能连累拼图本身。
 * @param refresh 传 true 会重扫候选项 —— 只给测试模拟「这台机器没字体」用。
 */
export function resolveLabelFont(refresh = false) {
  if (!refresh && labelFontCache !== undefined) return labelFontCache;
  labelFontCache = null;
  for (const file of labelFontCandidates()) {
    try {
      if (fs.statSync(file).isFile()) { labelFontCache = file; break; }
    } catch {}
  }
  return labelFontCache;
}

/** filtergraph 里路径要转正斜杠，并把冒号转义成 `\:`（否则会被当成参数分隔符）。 */
function escapeFilterPath(file) {
  return file.replace(/\\/g, '/').replace(/:/g, '\\:');
}

function readIfExists(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return null;
    return fs.readFileSync(file);
  } catch { return null; }
}

// ── 动图直传 / 转小 MP4（video_url 通道） ─────────────────────────────────
//
// 抽帧拼图给的是「N 张静止快照」，帧与帧之间的过程永远补不回来。实测 Agnes 的
// chat 接口接受 `type:'video_url'`（`data:video/gif;base64,…` 与 `data:video/mp4;…`
// 均 HTTP 200），返回按时间轴组织的描述（「初始状态 00:00.000 …」「0.2 秒→1.4 秒 …」），
// 且 usage 里带 `video_tokens` —— 这是**原生视频理解**，不是「把 N 张 JPEG 塞进
// image_url」能比的。
//
// 所以动图按两级处理，越靠前越保真：
//   ① 转 H.264 小 MP4（压缩率远高于 GIF，完整保留运动）——
//      实测 8.6 MB / 99 帧 / 2s 的动图 → 56 KB MP4，转码 345 ms，
//      模型拿到 190 字时间轴描述（「虫子从左侧飞到头顶，停了一下，再飞走」）；
//   ② 转码失败 → 回落抽帧拼图（normalizeImageForModel 原有逻辑）。
//
// ⚠️ 为什么**不**把 GIF 原样当 `video/gif` 直传（2026-11-14 实测踩到）：
//    500 张 9 帧 / 0.18s 的闪烁动图直传后，Agnes 侧解码器报
//    `Requested next frame while there are no more frames left` → HTTP 500。
//    GIF 的每帧 delay 可以是 0，时长与帧数对不上时模型侧按自己的 fps 要帧就会越界。
//    转一遍 MP4 会把时间轴写成规整的恒定帧率，既躲开这个坑，又把体积压掉两个数量级。

/** 动图转视频的默认参数（bridge.js 只做 config 覆盖）。 */
export const VIDEO_DEFAULTS = Object.freeze({
  // 转码目标宽度上限：640 宽足够看清「谁在动、怎么动」，再大只涨 token。
  maxWidth: 640,
  // 帧率上限：GIF 常见 10~20 fps，12 已够看清节奏，再高只涨体积。
  fps: 12,
  // 只送前 12 秒：动图极少真需要更长，且能挡住「几百帧的超长 GIF」。
  maxSeconds: 12,
  // 质量梯度：超限就往下走（crf 越大越糊、越小越清楚）。
  // 起点故意给到 24：这些 MP4 本来就只有几十 KB（上限 1 MiB 根本用不满），
  // 没理由为了省几 KB 把动作糊掉 —— 实测 crf 24 才能让「探头」这类小幅度动作被模型看出来。
  crfLadder: [24, 28, 32],
  // 转码硬超时比抽帧宽松：x264 编码比单纯 scale 慢。
  transcodeTimeoutMs: 45000
});

/**
 * 把一张动图整理成 `video_url` 能直接吃的字节。
 *
 * @param buf  原始动图字节
 * @param info sniffImage() 的结果（必须 animated）
 * @param opts { maxModelBytes, maxWidth, fps, maxSeconds, ffmpegPath, tmpDir, transcodeTimeoutMs }
 * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, transcoded?:boolean, error?:string}>}
 */
export async function toModelVideo(buf, info, opts = {}) {
  const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
  if (!bytes) return { ok: false, error: '动图字节为空' };
  if (!info || !info.animated) return { ok: false, error: '不是动图' };

  const maxBytes = clampInt(opts.maxModelBytes, 64 * 1024, HARD_MAX_MODEL_BYTES, MEDIA_DEFAULTS.maxModelBytes);
  const seconds = info.durationMs > 0 ? info.durationMs / 1000 : (info.frames * 0.1);
  const span = `${info.frames} 帧/${seconds.toFixed(1)}s`;

  const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
  const dir = makeTempWorkspace(opts.tmpDir);
  try {
    const inExt = info.format === 'gif' ? '.gif' : info.format === 'webp' ? '.webp' : '.bin';
    const inFile = path.join(dir, `in${inExt}`);
    fs.writeFileSync(inFile, buf);

    const maxWidth = clampInt(opts.maxWidth, 160, 1280, VIDEO_DEFAULTS.maxWidth);
    const maxSeconds = clampInt(opts.maxSeconds, 1, 60, VIDEO_DEFAULTS.maxSeconds);
    // 短动图不抽帧：0.18 秒 9 帧（50fps）的闪烁按 12fps 采只剩 2 帧，动作直接没了。
    // 长动图才按 12fps 采：几百帧全留只涨体积与 video_tokens，节奏 12fps 早够看清。
    const frames = Math.max(1, info.frames || 1);
    const sourceFps = frames / Math.max(0.05, seconds);
    const fps = frames <= 40
      ? clampInt(Math.round(sourceFps), 4, 50, VIDEO_DEFAULTS.fps)
      : clampInt(opts.fps, 4, 30, VIDEO_DEFAULTS.fps);
    // 宽必须偶数，否则 yuv420p 直接报错；高用 -2 让 ffmpeg 自己凑偶数。
    const width = Math.max(2, Math.round(Math.min(maxWidth, info.width) / 2) * 2);
    const vf = `fps=${fps},scale=${width}:-2:flags=lanczos`;
    const timeoutMs = clampInt(opts.transcodeTimeoutMs, 5000, 300000, VIDEO_DEFAULTS.transcodeTimeoutMs);

    let lastError = '未尝试';
    for (const crf of VIDEO_DEFAULTS.crfLadder) {
      const outFile = path.join(dir, `v-${crf}.mp4`);
      const run = await runFfmpeg(ffmpeg, [
        '-v', 'error', '-y', '-i', inFile,
        '-t', String(maxSeconds),
        '-an',
        '-vf', vf,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        outFile
      ], { timeoutMs });
      if (!run.ok) { lastError = run.error; continue; }
      const out = readIfExists(outFile);
      if (!out) { lastError = '转码输出为空'; continue; }
      if (out.length <= maxBytes) {
        const truncated = info.durationMs > maxSeconds * 1000;
        return {
          ok: true,
          buffer: out,
          mimeType: 'video/mp4',
          transcoded: true,
          note: `${span} → ${width}宽 ${fps}fps MP4 ${(out.length / 1024).toFixed(0)}KB` +
            (truncated ? `（只截了前 ${maxSeconds}s）` : '')
        };
      }
      lastError = `转码后仍 ${(out.length / 1024).toFixed(0)}KB，超过 ${(maxBytes / 1024).toFixed(0)}KB 上限`;
    }
    return { ok: false, error: `转码不可用（${lastError}）` };
  } finally {
    cleanupWorkspace(dir);
  }
}

/**
 * 把一段 MP4 转成 QQ 能直接当动图播的 GIF（给「AI 画动图」用）。
 *
 * 为什么不直接发 MP4：QQ 的 image 段会当动图自动循环播，video 段要用户点开、
 * 还带播放器 UI。既然要的是「会动的表情图」，落成 GIF 最贴合。
 *
 * 画质取舍：palettegen 用 stats_mode=diff（只为变化的区域分配调色板），
 * 比默认的全帧统计省色数、动起来更干净；paletteuse 用 bayer 抖动，
 * 大色块（卡通角色）不会出现网格噪点。ladder 从大到小试，超体积就退一档。
 *
 * @param buf  MP4 字节
 * @param opts { maxWidth, fps, maxSeconds, maxBytes, ladder:[[width,fps],…], ffmpegPath, timeoutMs, tmpDir }
 * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, error?:string}>}
 */
export async function transcodeVideoToGif(buf, opts = {}) {
  const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
  if (!bytes) return { ok: false, error: '视频字节为空' };
  const maxBytes = clampInt(opts.maxBytes, 256 * 1024, 20 * 1024 * 1024, 6 * 1024 * 1024);
  const maxSeconds = clampInt(opts.maxSeconds, 1, 30, 6);
  const ladder = Array.isArray(opts.ladder) && opts.ladder.length
    ? opts.ladder
    : [[480, 12], [400, 10], [320, 8]];
  const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
  const dir = makeTempWorkspace(opts.tmpDir);
  try {
    const inFile = path.join(dir, 'in.mp4');
    fs.writeFileSync(inFile, buf);
    let lastError = '未尝试';
    for (const [width, fps] of ladder) {
      const w = clampInt(width, 120, 1280, 480);
      const r = clampInt(fps, 4, 30, 12);
      const outFile = path.join(dir, `g-${w}-${r}.gif`);
      const vf = `fps=${r},scale=${w}:-1:flags=lanczos,split[a][b];`
        + `[a]palettegen=max_colors=200:stats_mode=diff[p];`
        + `[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`;
      const run = await runFfmpeg(ffmpeg, [
        '-v', 'error', '-y', '-i', inFile,
        '-t', String(maxSeconds),
        '-vf', vf,
        '-loop', '0',
        outFile
      ], { timeoutMs: clampInt(opts.timeoutMs, 5000, 300000, 90000) });
      if (!run.ok) { lastError = run.error; continue; }
      const out = readIfExists(outFile);
      if (!out) { lastError = '转 GIF 输出为空'; continue; }
      if (out.length <= maxBytes) {
        return {
          ok: true,
          buffer: out,
          mimeType: 'image/gif',
          note: `${w}宽 ${r}fps GIF ${(out.length / 1024).toFixed(0)}KB`
        };
      }
      lastError = `GIF 转出来 ${(out.length / 1024 / 1024).toFixed(1)}MB，超过 ${(maxBytes / 1024 / 1024).toFixed(1)}MB`;
    }
    return { ok: false, error: `MP4 转 GIF 失败（${lastError}）` };
  } finally {
    cleanupWorkspace(dir);
  }
}

// ── 主入口 ──────────────────────────────────────────────────────────────
/**
 * 把一张图整理成「可以安全交给 DSH / 模型」的形态。
 *
 * @param buf       原始字节
 * @param mimeType  调用方已知的 MIME（可能与实际不符，以字节探测为准）
 * @param opts      { maxModelBytes, maxLongEdge, gifFrames, gifTile, enabled, ffmpegPath, tmpDir, label, timeoutMs }
 * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, error?:string, skipped?:boolean}>}
 *   ok=false 只在「超大且压不动」时出现；调用方应把它变成一句可读的失败原因，而不是发空图。
 */
export async function normalizeImageForModel(buf, mimeType, opts = {}) {
  const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
  if (!bytes) return { ok: false, error: '图片字节为空' };
  if (opts.enabled === false) return { ok: true, buffer: buf, mimeType, note: '' };

  const info = sniffImage(buf);
  const plan = planNormalization(info, bytes, opts);
  if (!plan) {
    // 原样放行：这是绝大多数情况（小图），零额外延迟。
    return { ok: true, buffer: buf, mimeType: mimeType || (info ? `image/${info.format === 'jpeg' ? 'jpeg' : info.format}` : 'image/jpeg'), note: '' };
  }
  if (plan.action === 'reject') {
    return { ok: false, error: plan.reason, skipped: true };
  }

  const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
  const maxBytes = plan.maxBytes;
  const maxLongEdge = plan.maxLongEdge;

  const dir = makeTempWorkspace(opts.tmpDir);
  try {
    const inExt = info.format === 'jpeg' ? '.jpg' : `.${info.format}`;
    const inFile = path.join(dir, `in${inExt}`);
    fs.writeFileSync(inFile, buf);

    if (plan.action === 'animate') {
      const layout = planAnimation(info, opts);
      const tileWidth = clampInt(opts.gifTile, 64, 400, MEDIA_DEFAULTS.gifTile);
      const outFile = path.join(dir, 'strip.jpg');
      const baseVf = `fps=${layout.fps},scale=${tileWidth}:-1:flags=lanczos`;
      const tileVf = `tile=${layout.cols}x${layout.rows}:padding=4:margin=4:color=white`;
      const labelFont = resolveLabelFont();
      // 字号随格子宽度走：240 一格 → 15px，缩到 100 时降到 10px 仍可读。
      const labelSize = clampInt(Math.round(tileWidth / 16), 10, 18, 15);
      const labelVf = labelFont
        ? `,drawtext=fontfile=${escapeFilterPath(labelFont)}:text='#%{eif\\:n+1\\:d}'` +
          `:x=6:y=6:fontsize=${labelSize}:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=3`
        : '';
      const buildVf = (withLabel) => `${baseVf}${withLabel ? labelVf : ''},${tileVf}`;
      const renderStrip = (withLabel) => runFfmpeg(ffmpeg, [
        '-v', 'error', '-y', '-i', inFile,
        '-filter_complex', `[0:v]${buildVf(withLabel)}[out]`, '-map', '[out]',
        '-frames:v', '1', '-q:v', '4', outFile
      ], { timeoutMs: opts.timeoutMs });

      let labelled = !!labelFont;
      let run = await renderStrip(labelled);
      let out = run.ok ? readIfExists(outFile) : null;
      if (!out && labelled) {
        // 字体坏了 / drawtext 这个 build 没编进去 → 去掉标注重来一次，别让装饰拖垮主功能。
        run = await renderStrip(false);
        out = run.ok ? readIfExists(outFile) : null;
        if (out) labelled = false;
      }
      if (out && out.length <= maxBytes) {
        const seconds = (layout.durationMs / 1000).toFixed(1);
        const cells = `${layout.cols}×${layout.rows}`;
        // 全采和抽采要说不同的话：全都给了还喊「只采了 3/3 帧」是自相矛盾。
        const coverage = layout.sampleFrames >= layout.totalFrames
          ? `；这已经是它的全部 ${layout.totalFrames} 帧，帧与帧之间没有别的画面`
          : `；只采了 ${layout.sampleFrames}/${layout.totalFrames} 帧，帧与帧之间的过程看不到，别脑补中间动作`;
        return {
          ok: true,
          buffer: out,
          mimeType: 'image/jpeg',
          // 这段文字会原样出现在工具结果里（外面还会再包一层括号），所以**不要用嵌套括号**。
          // 三句话缺一不可：① 这是同一段动画的连续瞬间，不是多张图；② 覆盖了几帧、
          // 没覆盖的部分就是没看到；③ 每格有帧号，可以指认「第几格」。
          note: `动图 ${layout.totalFrames} 帧/${seconds}s → 等间隔抽 ${layout.sampleFrames} 帧拼成 ${cells} 网格，行优先 左上→右下` +
            (labelled ? '，每格左上角标了帧号' : '') +
            `；这是**同一段动画的连续瞬间**，不是 ${layout.sampleFrames} 张互不相干的图` +
            coverage +
            `。原图 ${(bytes / 1024 / 1024).toFixed(2)}MB`
        };
      }
      // 拼图失败（没 ffmpeg / 超时 / 还是太大）：退化到「能看多少算多少」。
      //
      // 退化上限取 max(maxBytes, HARD_MAX_MODEL_BYTES) 而不是就地拿 maxModelBytes：
      // 原实现里 1~3 MiB 的动图两边都过不去 —— 拼图失败、原图又超 maxModelBytes(1 MiB)，
      // 于是直接被判"看不了"（2026-10-26 实测日志：`动图 1.10MB 无法压缩`）。
      // 但 DSH 的真实炸栈线在 ≈3.20 MiB，1~3 MiB 的裸 GIF 是**安全**的，只是 DSH 会把它
      // 归一化成首帧。宁可给她一张"只看得到第一帧、且明说是首帧"的图，也不要说"看不了"。
      const rawCeiling = Math.max(maxBytes, HARD_MAX_MODEL_BYTES);
      const why = run.ok ? '输出仍超限' : run.error;
      if (bytes <= rawCeiling) {
        return {
          ok: true,
          buffer: buf,
          mimeType: mimeType || 'image/gif',
          // 措辞要让模型知道这是降级结果，别把第一帧当成全部剧情去编。
          note: `动图 ${layout.totalFrames} 帧/${(layout.durationMs / 1000).toFixed(1)}s，抽帧拼图不可用（${why}），这里只有**第一帧**、也就是动画刚开始那一刻；往后的动作一点都看不到，别按静止画面猜剧情。原图 ${(bytes / 1024 / 1024).toFixed(2)}MB`
        };
      }
      return { ok: false, error: `动图 ${(bytes / 1024 / 1024).toFixed(2)}MB 超出 ${(rawCeiling / 1024 / 1024).toFixed(1)}MB 兜底上限且压缩不可用（${why}）` };
    }

    // action === 'upscale'：小图放大到编码器够采样的尺寸（只放不缩，失败就原样放行）。
    if (plan.action === 'upscale') {
      const target = plan.targetEdge || UPSCALE_TARGET_EDGE;
      const scale = target / Math.max(info.width, info.height);
      if (!(scale > 1.02)) return { ok: true, buffer: buf, mimeType, note: '' };
      const width = Math.max(2, Math.round(info.width * scale) & ~1);
      const height = Math.max(2, Math.round(info.height * scale) & ~1);
      const outExt = pickOutputExt(info);
      const outFile = path.join(dir, `up${outExt}`);
      const args = ['-v', 'error', '-y', '-i', inFile, '-vf', `scale=${width}:${height}:flags=lanczos`];
      if (outExt === '.jpg') args.push('-q:v', '3');
      args.push(outFile);
      const run = await runFfmpeg(ffmpeg, args, { timeoutMs: opts.timeoutMs });
      const out = run.ok ? readIfExists(outFile) : null;
      if (out && out.length <= maxBytes) {
        return {
          ok: true,
          buffer: out,
          mimeType: outExt === '.jpg' ? 'image/jpeg' : 'image/png',
          note: `小图 ${info.width}×${info.height} 放大到 ${width}×${height}（原图太小，看不清远处的人和字）`
        };
      }
      // 放大失败不影响主链路：原图照发。
      return { ok: true, buffer: buf, mimeType, note: '' };
    }

    // action === 'shrink'：静态图降采样 + 重编码，最多试三轮（逐步缩小尺寸/降质量）。
    const outExt = pickOutputExt(info);
    let edge = maxLongEdge;
    let lastError = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const scale = Math.min(1, edge / Math.max(info.width, info.height));
      const width = Math.max(2, Math.round(info.width * scale) & ~1);
      const height = Math.max(2, Math.round(info.height * scale) & ~1);
      const outFile = path.join(dir, `out-${attempt}${outExt}`);
      const args = ['-v', 'error', '-y', '-i', inFile, '-vf', `scale=${width}:${height}:flags=lanczos`];
      if (outExt === '.jpg') args.push('-q:v', String(3 + attempt * 3));
      args.push(outFile);
      const run = await runFfmpeg(ffmpeg, args, { timeoutMs: opts.timeoutMs });
      if (!run.ok) { lastError = run.error; }
      else {
        const out = readIfExists(outFile);
        if (out && out.length <= maxBytes) {
          return {
            ok: true,
            buffer: out,
            mimeType: outExt === '.jpg' ? 'image/jpeg' : 'image/png',
            note: `原图 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB → ${width}×${height} ${(out.length / 1024).toFixed(0)}KB`
          };
        }
        lastError = '压缩后仍超限';
      }
      edge = Math.max(320, Math.round(edge * 0.7));
    }
    // 压不动：能安全放行的照发，只有超过 DSH 炸栈线以下的硬兜底才拒绝。
    // 静态图 DSH 自己会用 sharp 降采样，所以 1~3 MiB 的原图交给它比"看不了"强得多。
    if (bytes <= Math.max(maxBytes, HARD_MAX_MODEL_BYTES)) {
      return { ok: true, buffer: buf, mimeType, note: `原图 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB，本地压缩失败（${lastError}），按原图提供` };
    }
    return { ok: false, error: `${(bytes / 1024 / 1024).toFixed(2)}MB 压不到 ${(maxBytes / 1024).toFixed(0)}KB 以内（${lastError}）` };
  } finally {
    cleanupWorkspace(dir);
  }
}

/** 供日志/提示用的一句话摘要（不含 base64）。 */
export function describeImage(buf) {
  const info = sniffImage(buf);
  if (!info) return `未知格式 ${buf?.length ?? 0}B`;
  const parts = [`${info.format} ${info.width}×${info.height}`, `${(buf.length / 1024).toFixed(0)}KB`];
  if (info.animated) parts.push(`动图 ${info.frames} 帧${info.durationMs ? `/${(info.durationMs / 1000).toFixed(1)}s` : ''}`);
  return parts.join(' ');
}
