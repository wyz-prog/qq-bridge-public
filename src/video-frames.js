/**
 * 视频抽帧（共享模块，DSH 与 WorkBuddy 共用）
 *
 * 【为什么需要】
 * 让 AI 能"看"视频，最稳妥的通用做法是把视频均匀抽成若干帧图片，
 * 再走已有的 image → vision 管线（DSH 早已跑通）。原生视频 API 只有 Gemini
 * 支持，而我们的模型链没有，所以走"抽帧"这条最通用的路。
 *
 * 【ffmpeg 从哪来（关键约束）】
 * 抽帧必须靠 ffmpeg。本项目优先用**项目内 vendored** 的：
 *   D:/qq-bridge/.bin/ffmpeg.exe   （免系统装、随项目带走，符合"资产可恢复"偏好）
 * 其次回退 ffmpeg-static 包，再回退系统 PATH 上的 ffmpeg。
 * 任何一个存在即可；全没有时抛出清晰可安装错误，绝不静默失败。
 *
 * 【设计约束】
 * - 任何失败都向上抛 VideoFramesError，由调用方降级（DSH 降级成 [视频]，不阻断消息）。
 * - 只依赖 Node 内置能力（fs/os/path/child_process）+ 外部 ffmpeg 二进制。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export class VideoFramesError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'VideoFramesError';
    this.code = opts.code || 'VIDEO_FRAMES';
  }
}

// 探测可用 ffmpeg：项目 vendored → ffmpeg-static 包 → 系统 PATH。
// 返回可执行路径，或 null。
export async function resolveFfmpeg() {
  const candidates = [];

  // 1) 项目 vendored：跨平台文件名
  const projName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  candidates.push(path.resolve(__dirname, '..', '.bin', projName));

  // 2) ffmpeg-static 包（npm i ffmpeg-static）
  try {
    const mod = await import('ffmpeg-static');
    const p = mod && (mod.default || mod);
    if (p) candidates.push(String(p));
  } catch { /* 未安装，忽略 */ }

  // 3) 系统 PATH
  candidates.push('ffmpeg');

  for (const c of candidates) {
    if (c === 'ffmpeg') {
      // 探测 PATH 上的 ffmpeg
      try {
        await execFileP('ffmpeg', ['-version'], { timeout: 5000, windowsHide: true });
        return 'ffmpeg';
      } catch { /* 没有 */ }
      continue;
    }
    try {
      await fs.promises.access(c, fs.constants.F_OK);
      // 验证真的是能跑的 ffmpeg（避免占位/损坏文件）
      await execFileP(c, ['-version'], { timeout: 8000, windowsHide: true });
      return c;
    } catch { /* 不存在或不可执行 */ }
  }
  return null;
}

// 抽帧所需的最低 ffmpeg 主版本。
// 为什么是 6 而不是写死 9.0.2：本地投的是 9.0.2，但 PATH/ffmpeg-static 回退可能是别的版本；
// 硬编码精确版本会让「升级」变成「体检报错」，所以只卡一条能力底线（>=6 起 H.265/AV1 解析稳定）。
// 升级到新大版本时**不需要**改这个常量。
export const FFMPEG_MIN_MAJOR = 6;

// 判断某个 ffmpeg 路径来自哪一层（供体检报告用）。
function ffmpegSourceOf(p) {
  if (p === 'ffmpeg') return 'PATH';
  const vendored = path.resolve(__dirname, '..', '.bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  try {
    if (path.resolve(p) === vendored) return 'vendored';
  } catch { /* 忽略 */ }
  return 'ffmpeg-static';
}

function sizeOf(p) {
  try {
    if (p === 'ffmpeg') return null;
    return fs.statSync(p).size;
  } catch { return null; }
}

/**
 * 探测**指定路径**的 ffmpeg 是否真的可执行并取版本号（供体检/自检复用）。
 * 返回 { ok, reason, path, source, version, versionRaw, major, minor, patch, sizeBytes, probeMs }
 * reason 取值：missing（文件不在） / not-executable（在但跑不起来，典型=被截断/被隔离） / ok
 * 关键点：只认 `-version` 真的跑出 ffmpeg 横幅，**不看文件头**——
 * 2026-11-10 踩过「有 MZ 头但 Windows 报不是有效应用程序」的截断 exe，看文件头会误判成好的。
 */
export async function probeFfmpegExecutable(p, { timeoutMs = 8000 } = {}) {
  const started = Date.now();
  const base = { path: p, source: ffmpegSourceOf(p), sizeBytes: sizeOf(p) };
  if (p !== 'ffmpeg') {
    try { await fs.promises.access(p, fs.constants.F_OK); } catch {
      return { ok: false, reason: 'missing', version: null, versionRaw: null, major: null, minor: null, patch: null, probeMs: Date.now() - started, ...base };
    }
  }
  let text = '';
  try {
    const r = await execFileP(p, ['-version'], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 });
    text = String(r.stdout || '') || String(r.stderr || '');
  } catch (e) {
    text = String((e && (e.stdout || e.stderr)) || '');
  }
  const head = (text.split(/\r?\n/)[0] || '').trim();
  const m = /ffmpeg version n?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(head);
  if (!m) {
    return { ok: false, reason: 'not-executable', version: null, versionRaw: null, major: null, minor: null, patch: null, probeMs: Date.now() - started, ...base };
  }
  const raw = (/ffmpeg version\s+(\S+)/i.exec(head) || [])[1] || m[0].replace(/ffmpeg version\s*/i, '');
  return {
    ok: true,
    reason: 'ok',
    version: `${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}`,
    versionRaw: raw,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] ? Number(m[3]) : null,
    probeMs: Date.now() - started,
    ...base,
  };
}

// 探测「当前会真正用到的那个 ffmpeg」（走 resolveFfmpeg 的优先级），并带版本信息。
export async function probeFfmpeg(opts) {
  const started = Date.now();
  let p = null;
  try { p = await resolveFfmpeg(); } catch { p = null; }
  if (!p) {
    return {
      ok: false, reason: 'missing', path: null, source: null,
      version: null, versionRaw: null, major: null, minor: null, patch: null,
      sizeBytes: null, probeMs: Date.now() - started,
    };
  }
  return probeFfmpegExecutable(p, opts);
}

// 强制要求 ffmpeg，缺失时抛出带安装指引的错误。
export async function requireFfmpeg() {
  const f = await resolveFfmpeg();
  if (!f) {
    throw new VideoFramesError(
      '未找到 ffmpeg，无法抽取视频帧。任选其一安装：\n' +
      '  ① 项目内投放：把 ffmpeg.exe 放到 D:/qq-bridge/.bin/ffmpeg.exe（从 https://www.gyan.dev/ffmpeg/builds/ 下载 ffmpeg-release-essentials.zip 解压即得）；\n' +
      '  ② 或 npm i ffmpeg-static（会自动落到 node_modules）。\n' +
      '本机若网络受限导致自动下载失败，走 ① 手动投放即可，无需联网安装。'
    );
  }
  return f;
}

// 读取视频元数据：时长(秒)/宽/高/是否含音轨。
// 不抛异常（ffmpeg -i 即使成功也走 stderr），失败时字段为 null。
export async function getMetadata(videoPath, ffmpeg) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  let stderr = '';
  try {
    await execFileP(ffmpeg, ['-hide_banner', '-i', videoPath], {
      timeout: 30000, windowsHide: true,
      // ffmpeg -i 必然非零退出（缺输出文件），忽略退出码只看 stderr
    });
  } catch (e) {
    stderr = (e && (e.stderr || e.stdout)) || '';
  }
  if (!stderr) stderr = '';
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const durationSec = dur
    ? (+dur[1]) * 3600 + (+dur[2]) * 60 + parseFloat(dur[3])
    : null;
  const wh = /,?\s*(\d{2,})x(\d{2,})/.exec(stderr);
  const width = wh ? +wh[1] : null;
  const height = wh ? +wh[2] : null;
  const hasAudio = /Stream #\d+:\d+.*?: Audio/.test(stderr);
  return { durationSec, width, height, hasAudio, raw: stderr.slice(0, 400) };
}

// ===== 视觉 token 成本模型（Qwen3-VL 口径，2026-11-26 加）=====
// 32×32 像素 = 1 个视觉 token，另加 2 个固定模板 token。
// 这是判断"抽 30 帧到底烧多少上下文"的唯一可靠口径：
// **图片 token 只由像素决定，与文件体积/压缩质量无关**——压 PNG 体积不省钱，降分辨率才省钱。
// 实测（1080×1920 抖音竖屏原片）单帧 2,042 token，30 帧 61,260，40 帧 81,680，足够打爆上下文。
export function estimateVisionTokens(width, height) {
  const w = Number(width), h = Number(height);
  if (!(w > 0) || !(h > 0)) return 0;
  return Math.ceil(h / 32) * Math.ceil(w / 32) + 2;
}

/**
 * 在总视觉 token 预算内，为 n 帧规划统一的输出尺寸。
 *
 * 规则：
 *  - 每帧预算 = tokenBudget / n，帧越多每帧越小，**总量恒定**不爆上下文；
 *  - 只缩不放（scale<=1），长边另有硬上限 maxEdge；
 *  - 长边有硬下限 minEdge：太小读不清抖音大字幕，触底时宁可略超预算并标 note；
 *  - 源尺寸未知（getMetadata 失败）时 scale=null，由 ffmpeg 侧退回"只限长边"。
 *
 * 返回 { width, height, scale, tokenPerFrame, tokenTotal, budget, perFrame, note }
 */
export function planFrameSize(srcW, srcH, n, opts = {}) {
  const budget = Number(opts.tokenBudget) > 0 ? Number(opts.tokenBudget) : 15000;
  const maxEdge = Number(opts.maxEdge) > 0 ? Number(opts.maxEdge) : 1280;
  const minEdge = Number(opts.minEdge) > 0 ? Number(opts.minEdge) : 256;
  const frames = Math.max(1, Math.floor(Number(n)) || 1);
  const perFrame = Math.max(4, Math.floor(budget / frames));
  const w0 = Number(srcW), h0 = Number(srcH);
  if (!(w0 > 0) || !(h0 > 0)) {
    return { width: null, height: null, scale: null, tokenPerFrame: null, tokenTotal: null, budget, perFrame, note: 'size-unknown' };
  }
  const longEdge = Math.max(w0, h0);
  // 尺寸取偶数：mjpeg 友好，也让 ceil(x/32) 的边界不那么脆
  const dimOf = (s) => ({
    width: Math.max(2, Math.round((w0 * s) / 2) * 2),
    height: Math.max(2, Math.round((h0 * s) / 2) * 2),
  });
  let hi = Math.min(1, maxEdge / longEdge);          // 上界：不放大、不超长边上限
  let lo = Math.min(hi, minEdge / longEdge);         // 下界：长边不低于 minEdge
  // 二分：找"每帧 token 仍满足预算"的最大 scale（22 次足够收敛到 1e-6）
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const d = dimOf(mid);
    if (estimateVisionTokens(d.width, d.height) <= perFrame) lo = mid; else hi = mid;
  }
  const scale = lo;
  const d = dimOf(scale);
  const tokenPerFrame = estimateVisionTokens(d.width, d.height);
  return {
    width: d.width, height: d.height, scale: Number(scale.toFixed(5)),
    tokenPerFrame, tokenTotal: tokenPerFrame * frames, budget, perFrame,
    // 已压到 minEdge 仍超预算：接受超预算（可读性优先），但必须让上层看得见
    note: tokenPerFrame > perFrame ? 'over-budget-at-min-edge' : '',
  };
}

// 组装 -vf 里的缩放表达式。
// **不能**再用旧写法 scale=min(1280,iw):-1 —— 它只限宽：抖音竖屏 1080×1920 宽度不超 1280
// 就完全不缩放（11-26 实测输入 1080×1920 输出仍是 1080×1920），单帧 2,042 token，
// 30 帧 6.1 万 token 直接打爆。这里按等比系数把长短边一起缩，trunc(x/2)*2 保偶数。
// 用 iw/ih 表达式而非固定像素：能自动兼容手机视频的旋转元数据（实际解码尺寸可能与
// getMetadata 读到的不一致）。
function buildScaleFilter(plan, maxEdge) {
  const s = Number(plan?.scale);
  if (Number.isFinite(s)) {
    if (s >= 0.98) return null; // 几乎不用缩，省一次滤镜开销
    const e = s.toFixed(5);
    return `scale='trunc(iw*${e}/2)*2':'trunc(ih*${e}/2)*2'`;
  }
  // 源尺寸未知：双向兜底，长边超 maxEdge 才缩
  return `scale='if(gte(iw,ih),min(${maxEdge},iw),-2)':'if(gte(iw,ih),-2,min(${maxEdge},ih))'`;
}

// 均匀采样 count 帧（默认 8），输出 JPEG 到 outDir。
// 返回 { frames:[绝对路径], metadata, outDir, times:[真实抽取时刻], plan }。
//
// reserveFrames：给调用方"稍后还要再抽的帧"预留名额（视频理解会补场景切点帧）。
// 规划尺寸时按 n + reserveFrames 算，否则预算会被均匀帧吃光：
// 30 帧按 n=30 规划吃掉 14,850，再补 8 张切点帧就冲到 18,810，超预算 25%。
export async function extractFrames(videoPath, {
  count = 8, outDir, ffmpeg, quality = 3,
  tokenBudget = 15000, maxEdge = 1280, minEdge = 256,
  reserveFrames = 0, singlePassMaxSec = 900,
} = {}) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  if (!path.isAbsolute(videoPath) && !videoPath.startsWith('file://')) {
    throw new VideoFramesError(`videoPath 必须是绝对路径：${videoPath}`);
  }
  outDir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'vq-frames-'));
  await fs.promises.mkdir(outDir, { recursive: true });

  const meta = await getMetadata(videoPath, ffmpeg);
  const dur = meta.durationSec || 0;
  // 按时长自适应采样：短视频少抽、长视频多抽，让"几分钟的视频"也能看全脉络。
  // 传入的 count 作为"最低帧数"下限（兼容旧的 frameCount:8 调用与测试）；
  // 时长每 4 秒补 1 帧，封顶 40（原硬上限 16 太小，2 分钟视频只看 8 帧漏内容）。
  // 封顶 40 是 token 与覆盖度的折中：frameCount=8 时 2 分钟→30 帧、3 分钟→40 帧。
  const adaptive = dur > 0 ? Math.ceil(dur / 4) : 0;
  const n = Math.max(1, Math.min(Math.max(count, adaptive), 40));

  // 尺寸由 token 预算反推：总预算恒定 15,000，帧多则每帧自动变小。
  // 名额按 n + reserveFrames 算，切点帧复用同一 plan，两者合计不超预算。
  const slots = n + Math.max(0, Math.floor(Number(reserveFrames) || 0));
  const plan = planFrameSize(meta.width, meta.height, slots, { tokenBudget, maxEdge, minEdge });
  // 预算账：plan 里的 tokenTotal 是按 slots 算的，这里另给一份"均匀帧实际占用"
  const uniformTokens = (plan.tokenPerFrame || 0) * n;

  const times = [];
  if (dur > 0) {
    for (let i = 0; i < n; i++) {
      // 避开首尾各 3%，取中段均匀点
      const t = (dur * (i + 0.5)) / n;
      times.push(Math.max(0, Math.min(t, dur - 0.05)));
    }
  } else {
    // 未知时长：逐秒兜底采样
    for (let i = 0; i < n; i++) times.push(i + 0.5);
  }

  const frames = [];
  let usedSinglePass = false;
  // 与实际帧一一对应的抽取时刻。**必须在这里记录，不能让上层用 frames.length 反推**：
  // 中间任何一帧抽失败都会让 frames.length < n，按 (dur*(i+0.5))/frames.length 反推
  // 会把后面所有时间戳算错（11-26 实测发现，模型拿到的 "@12.5s" 与画面不符）。
  const frameTimes = [];
  const vf = buildScaleFilter(plan, maxEdge);
  const vfSuffix = vf ? `,${vf}` : '';

  // 抽取策略按视频长度二选一（11-26 实测）：
  // - 短视频（<=900s）：**一次 ffmpeg 跑完**。逐帧串行启 30 次进程要 4,003ms，
  //   一次 fps 等间隔取样只要 390ms——同一个视频快一个数量级。
  // - 长视频（>900s）：仍逐帧 -ss 输入定位。一次跑完要解码整条片，
  //   40 帧把一小时全解一遍反而是倒退，此时 seek 只解关键帧附近更划算。
  const useSinglePass = dur > 0 && dur <= Math.max(30, Number(singlePassMaxSec) || 900);
  if (useSinglePass) {
    const interval = dur / n; // 等间隔（秒）
    // fps 滤镜的 start_time 把首帧推到半格，等价于旧公式 (i+0.5)*interval，时间戳口径不变
    const fpsExpr = `fps=fps=${(1 / interval).toFixed(6)}:start_time=${(interval / 2).toFixed(3)}`;
    try {
      // 先清掉 outDir 里同名的旧帧：调用方若复用一个 outDir（重试/重抽），
      // 残帧会被下面的 readdir 当成"本次产物"，时间戳与画面就整体错位。
      try {
        for (const f of await fs.promises.readdir(outDir)) {
          if (/^frame_\d+\.jpg$/i.test(f)) await fs.promises.rm(path.join(outDir, f), { force: true });
        }
      } catch { /* 目录读不到就交给下面的 ffmpeg 去暴露问题 */ }
      await execFileP(ffmpeg, [
        '-hide_banner', '-loglevel', 'error',
        '-i', videoPath,
        '-vf', `${fpsExpr}${vfSuffix}`,
        // 不能用 -vsync vfr：ffmpeg 9 已删除该选项，会直接报
        // "Unrecognized option 'vsync' / Error splitting the argument list" 并退出 8，
        // 然后静默退回串行 seek（多花 10 倍时间还看不出来）。fps 滤镜本身输出 CFR，
        // image2 封装器无需额外帧同步参数。
        '-c:v', 'mjpeg', '-q:v', String(quality),
        '-y', path.join(outDir, 'frame_%03d.jpg'),
      ], { timeout: 180000, windowsHide: true });
      const files = (await fs.promises.readdir(outDir))
        .filter((f) => /^frame_\d+\.jpg$/i.test(f))
        .sort();
      for (let i = 0; i < files.length && i < n; i++) {
        const p = path.join(outDir, files[i]);
        try {
          const st = await fs.promises.stat(p);
          if (!st.size) continue;
          frames.push(p);
          frameTimes.push(Math.max(0, Math.min((i + 0.5) * interval, dur - 0.05)));
        } catch { /* 单张不可读，跳过，时间戳同步不记录 */ }
      }
      if (frames.length) usedSinglePass = true;
    } catch { /* 一次抽帧失败 → 落到下面的逐帧兜底 */ }
  }

  // 逐帧 seek 兜底：一次性方案失败、或长视频走这条。
  // 输出 JPEG（PNG 是无损的，-q:v 对它完全不生效——30 帧 base64 后 1.29MB、
  // 而且体积根本不省 token，省 token 靠的是上面降分辨率）。
  if (frames.length === 0) {
    for (let i = 0; i < times.length; i++) {
      const out = path.join(outDir, `seek_${String(i).padStart(2, '0')}.jpg`);
      try {
        await execFileP(ffmpeg, [
          '-ss', String(times[i].toFixed(3)),
          '-i', videoPath,
          '-frames:v', '1',
          '-c:v', 'mjpeg', '-q:v', String(quality),
          ...(vf ? ['-vf', vf] : []),
          '-y', out,
        ], { timeout: 30000, windowsHide: true });
        await fs.promises.access(out, fs.constants.F_OK);
        frames.push(out);
        frameTimes.push(times[i]);
      } catch { /* 这一帧抽失败，跳过（时间戳同步不记录，保持一一对应） */ }
    }
  }

  if (frames.length === 0) {
    throw new VideoFramesError('未能从视频抽取到任何帧（视频可能损坏或编码不受支持）');
  }
  // plan 里带上预算账，方便上层日志如实报"均匀帧占多少、还有多少留给切点"
  const planOut = {
    ...plan,
    slots,                                   // 规划用的总名额（均匀 + 预留）
    uniformFrames: n,                        // 本次均匀帧实际帧数
    uniformTokens,                           // 均匀帧实际占用
    reservedFrames: slots - n,               // 留给切点帧的名额
  };
  return { frames, metadata: meta, outDir, times: frameTimes, plan: planOut, mode: usedSinglePass ? 'single-pass' : 'seek' };
}

/**
 * 场景切点检测（2026-11-26 三路证据包）：用 ffmpeg 内置 scdet 找镜头切换点。
 * 为什么需要：均匀抽帧"假设信息均匀分布"，但抖音/快剪视频信息集中在切点附近；
 * 行家做法是"均匀打底 + 场景切点补帧"，本函数提供后半段。
 * 解析真实 stderr 格式：frame:N pts_time:X → lavfi.scd.score=Y（阈值以上算切点）。
 * 失败不抛断主链路：返回空数组，调用方按"没有切点"降级成纯均匀抽帧。
 */
export async function detectSceneCuts(videoPath, { ffmpeg, threshold = 10, limit = 24 } = {}) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  try {
    const { stderr } = await execFileP(ffmpeg, [
      '-hide_banner', '-i', videoPath,
      '-vf', `scdet=threshold=${threshold},metadata=print:key=lavfi.scd.score`,
      '-an', '-f', 'null', '-'
    ], { timeout: 120000, windowsHide: true, maxBuffer: 8 << 20 });
    const text = String(stderr || '');
    const cuts = [];
    // 逐行扫描：metadata=print 每帧两行，但中间夹着 `[Parsed_metadata_1 @ 0x...]` 日志前缀，
    // 不能用紧邻正则（11-26 实测 TOTAL_MATCH=0 就是这么踩的）。记住上一行 pts_time，
    // 遇 score 行配对；且只收超阈值的帧——否则 slice 取到的全是开头 0 分帧。
    let lastTime = null;
    for (const line of text.split(/\r?\n/)) {
      const tm = /pts_time:([\d.]+)/.exec(line);
      if (tm) { lastTime = Number(tm[1]); continue; }
      const sm = /lavfi\.scd\.score=([\d.]+)/.exec(line);
      if (sm && lastTime != null) {
        const score = Number(sm[1]);
        if (Number.isFinite(score) && score >= threshold && Number.isFinite(lastTime) && lastTime >= 0) {
          cuts.push({ time: lastTime, score });
        }
        lastTime = null;
      }
    }
    return cuts.slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}

/** 在指定时间点列表抽帧（各点前后不放宽，按给定秒数逐一 seek）。失败逐帧跳过。 */
export async function extractFramesAtTimes(videoPath, times, {
  ffmpeg, outDir, quality = 3, plan, tokenBudget = 15000, maxEdge = 1280, minEdge = 256,
} = {}) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  outDir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'vq-cuts-'));
  await fs.promises.mkdir(outDir, { recursive: true });
  const list = Array.isArray(times) ? times : [];
  // 切点帧要和均匀帧同一尺寸（同一屏字大一样，模型比较好读）：
  // 调用方可直接传 plan 复用，省一次 getMetadata 探测。
  let p = plan;
  if (!p) {
    try {
      const meta = await getMetadata(videoPath, ffmpeg);
      p = planFrameSize(meta.width, meta.height, Math.max(1, list.length), { tokenBudget, maxEdge, minEdge });
    } catch { p = null; }
  }
  const vf = buildScaleFilter(p, maxEdge);
  const frames = [];
  for (let i = 0; i < list.length; i++) {
    const out = path.join(outDir, `cut_${String(i).padStart(2, '0')}.jpg`);
    try {
      await execFileP(ffmpeg, [
        '-ss', String(Number(list[i]).toFixed(3)), '-i', videoPath,
        '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', String(quality),
        ...(vf ? ['-vf', vf] : []), '-y', out
      ], { timeout: 30000, windowsHide: true });
      await fs.promises.access(out, fs.constants.F_OK);
      frames.push({ path: out, time: Number(list[i]) });
    } catch { /* 单帧失败跳过 */ }
  }
  return frames;
}

/** 从视频抽音频到临时 mp3（供 ASR 转文字）。返回 { path } 或 null。 */
export async function extractAudio(videoPath, { ffmpeg, outDir } = {}) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  outDir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'vq-audio-'));
  await fs.promises.mkdir(outDir, { recursive: true });
  const out = path.join(outDir, 'audio.mp3');
  try {
    await execFileP(ffmpeg, [
      '-i', videoPath, '-vn', '-acodec', 'libmp3lame', '-q:a', '5', '-y', out
    ], { timeout: 120000, windowsHide: true });
    await fs.promises.access(out, fs.constants.F_OK);
    const st = await fs.promises.stat(out);
    return st.size > 0 ? { path: out, bytes: st.size } : null;
  } catch { return null; }
}

/**
 * 从视频抽音频并**按时间切成若干段**，供分段 ASR 用（2026-11-26 新增）。
 *
 * 【为什么切】qwen3-asr-flash 走 chat/completions，只回一整段纯文本、**不带时间戳**。
 * 3 分钟视频把口播压成一块文本，模型就没法回答"说到这句话时画面是什么"——
 * 帧有时间、语音没时间，两路证据对不上。切成 N 段并行转写后，每段自带
 * [开始–结束] 区间，模型能按时间把"话"和"画面"对齐；并行发起，总延迟≈最慢那一段，
 * 音频总量不变所以成本基本不变。切段失败时上层退回整段转写。
 *
 * 返回 [{ path, start, end }]，按时间升序；一段都切不出来返回 []。
 */
export async function extractAudioChunks(videoPath, {
  ffmpeg, outDir, durationSec, chunkSec = 40, maxChunks = 8,
} = {}) {
  ffmpeg = ffmpeg || await requireFfmpeg();
  outDir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'vq-achunk-'));
  await fs.promises.mkdir(outDir, { recursive: true });
  const dur = Number(durationSec);
  if (!(dur > 0)) return [];
  // 段长自适应：段数不超 maxChunks，且每段至少 20 秒（太短会把一句话拦腰切断）
  const n = Math.max(1, Math.min(maxChunks, Math.ceil(dur / chunkSec)));
  const step = dur / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const start = i * step;
    const end = Math.min(dur, start + step);
    const f = path.join(outDir, `chunk_${String(i).padStart(2, '0')}.mp3`);
    try {
      await execFileP(ffmpeg, [
        '-ss', String(start.toFixed(3)),
        '-t', String(Math.max(0.5, end - start).toFixed(3)),
        '-i', videoPath, '-vn', '-acodec', 'libmp3lame', '-q:a', '5', '-y', f,
      ], { timeout: 60000, windowsHide: true });
      await fs.promises.access(f, fs.constants.F_OK);
      const st = await fs.promises.stat(f);
      if (st.size > 0) out.push({ path: f, start, end });
    } catch { /* 这一段切失败，跳过；上层看数量和长度决定要不要退回整段 */ }
  }
  return out;
}

// 便捷：把抽出的帧（JPEG）读成 base64（供 vision 管线当 image 部件）。
export async function framesToBase64(frames) {
  const out = [];
  for (const f of frames) {
    const buf = await fs.promises.readFile(f);
    out.push({ path: f, base64: buf.toString('base64'), bytes: buf.length });
  }
  return out;
}
