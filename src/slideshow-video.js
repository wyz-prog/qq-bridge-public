/**
 * slideshow-video.js — 把一组「连续分镜图」合成一段真实可播放的短视频（mp4）。
 *
 * 背景（2026-12-02）：
 *   小吉的模型名虽叫 seedance，但 DSH 家会话只给她挂了文生图（loomy_image），
 *   视频生成接口没接进来。她自己给出的可行路径是：文生图出连续分镜 → 代码合成
 *   带淡入淡出/缓慢缩放转场的短视频。本模块就是这条路的「代码合成」那一半：
 *   不吃 seedance 视频接口、不烧额外积分，只用现成图片 + 本机 ffmpeg。
 *
 * 能力：
 *   - 序列图 → mp4（H.264 + AAC 静音轨，QQ/浏览器都能播）
 *   - 相邻镜头 xfade 交叉溶解（可关）
 *   - 每镜头 zoompan 缓慢推镜（Ken Burns，可关）
 *   - 统一分辨率/帧率、超时、临时目录清理、参数校验
 *
 * 用法：
 *   import { imagesToVideo } from './slideshow-video.js';
 *   const { buffer, meta } = await imagesToVideo([buf1, buf2, buf3], {
 *     secondsPerImage: 2.2, width: 720, height: 1280, fps: 24,
 *     transition: 0.6, zoom: 0.04,
 *   });
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveFfmpeg } from './video-frames.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 合成默认参数（竖屏 9:16，适合 QQ 直接看）。 */
export const SLIDESHOW_DEFAULTS = Object.freeze({
  secondsPerImage: 2.2,   // 每个镜头停留秒数
  width: 720,             // 输出宽
  height: 1280,           // 输出高（9:16）
  fps: 24,
  transition: 0.6,        // xfade 交叉溶解秒数；0 = 硬切
  zoom: 0.04,             // zoompan 缓慢放大比例；0 = 不推镜
  maxImages: 12,          // 分镜上限（防一次塞太多）
  minImages: 2,
  timeoutMs: 180000,      // 合成总超时
});

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

function runFfmpeg(ffmpeg, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, error: `ffmpeg 启动失败：${error?.message ?? error}` });
      return;
    }
    let stderr = '';
    try { child.stderr?.on('data', (c) => { if (stderr.length < 4000) stderr += c.toString(); }); } catch {}
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      settle({ ok: false, error: `ffmpeg 合成超时（${Math.round(timeoutMs / 1000)}s）`, stderr });
    }, timeoutMs);
    child.on('error', (error) => settle({
      ok: false,
      error: error?.code === 'ENOENT' ? '找不到 ffmpeg' : `ffmpeg 不可用：${error?.message ?? error}`,
      stderr,
    }));
    child.on('close', (code) => settle(code === 0 ? { ok: true, stderr } : {
      ok: false, error: `ffmpeg 退出码 ${code}`, stderr,
    }));
  });
}

/**
 * 把一组图片 buffer 合成 mp4。
 * @param {Buffer[]} images 连续分镜图（至少 2 张）
 * @param {object} opts 见 SLIDESHOW_DEFAULTS
 * @returns {Promise<{buffer:Buffer, meta:object}>}
 */
export async function imagesToVideo(images, opts = {}) {
  const list = Array.isArray(images) ? images.filter((b) => Buffer.isBuffer(b) && b.length > 0) : [];
  if (list.length < SLIDESHOW_DEFAULTS.minImages) {
    throw new Error(`合成视频至少需要 ${SLIDESHOW_DEFAULTS.minImages} 张分镜图（实际 ${list.length} 张）`);
  }
  if (list.length > SLIDESHOW_DEFAULTS.maxImages) {
    throw new Error(`分镜图最多 ${SLIDESHOW_DEFAULTS.maxImages} 张（实际 ${list.length} 张）`);
  }

  const sec = clamp(opts.secondsPerImage, 0.5, 10, SLIDESHOW_DEFAULTS.secondsPerImage);
  const width = Math.round(clamp(opts.width, 160, 1920, SLIDESHOW_DEFAULTS.width) / 2) * 2; // H.264 要偶数
  const height = Math.round(clamp(opts.height, 160, 1920, SLIDESHOW_DEFAULTS.height) / 2) * 2;
  const fps = clamp(opts.fps, 8, 60, SLIDESHOW_DEFAULTS.fps);
  const transRaw = clamp(opts.transition ?? SLIDESHOW_DEFAULTS.transition, 0, sec - 0.2, SLIDESHOW_DEFAULTS.transition);
  const zoom = clamp(opts.zoom ?? SLIDESHOW_DEFAULTS.zoom, 0, 0.3, SLIDESHOW_DEFAULTS.zoom);
  const timeoutMs = clamp(opts.timeoutMs, 10000, 600000, SLIDESHOW_DEFAULTS.timeoutMs);

  const ffmpeg = await resolveFfmpeg();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-slideshow-'));
  const inputs = [];
  try {
    // 1. 落盘分镜图（用 concat demuxer，避免文件名/空格踩坑）
    for (let i = 0; i < list.length; i += 1) {
      const f = path.join(dir, `shot-${String(i).padStart(3, '0')}.jpg`);
      fs.writeFileSync(f, list[i]);
      inputs.push(f);
    }

    const useXfade = transRaw > 0 && list.length >= 2;
    const useZoom = zoom > 0;

    // 2. 每张图 → 定长、统一尺寸、可选缓慢推镜的静帧视频段
    const frameDur = sec; // 每段时长（含转场时，xfade 会让总时长略短，见下）
    const segFiles = [];
    for (let i = 0; i < inputs.length; i += 1) {
      const out = path.join(dir, `seg-${String(i).padStart(3, '0')}.mp4`);
      let vf = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
      if (useZoom) {
        // zoompan：从 1.0 缓慢放大到 1+zoom，整段平滑推进
        const totalFrames = Math.max(2, Math.round(frameDur * fps));
        const zexpr = `min(zoom+${(zoom / totalFrames).toFixed(8)},1+${zoom})`;
        vf += `,zoompan=z='${zexpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      } else {
        vf += `,fps=${fps}`;
      }
      const args = [
        '-v', 'error', '-y',
        '-loop', '1', '-framerate', String(fps), '-i', inputs[i],
        '-vf', vf,
        '-t', String(frameDur),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-pix_fmt', 'yuv420p', '-an',
        out,
      ];
      const r = await runFfmpeg(ffmpeg, args, timeoutMs);
      if (!r.ok) throw new Error(`第 ${i + 1} 张分镜合成失败：${r.error}${r.stderr ? ' | ' + r.stderr.slice(-300) : ''}`);
      segFiles.push(out);
    }

    // 3. 拼接：单段直接拷；多段且开启转场用 xfade 交叉溶解，否则 concat 硬切
    const finalFile = path.join(dir, 'final.mp4');
    let concatArgs;
    if (useXfade && segFiles.length >= 2) {
      // xfade 链式：每段偏移 = 前段时长 - 已累计的转场重叠
      const filterParts = [];
      let prev = '[0:v]';                       // 第一段视频流 label
      let offset = (frameDur - transRaw).toFixed(3);
      for (let i = 1; i < segFiles.length; i += 1) {
        const outLabel = `x${i}`;
        filterParts.push(
          `${prev}[${i}:v]xfade=transition=fade:duration=${transRaw.toFixed(3)}:offset=${offset}[${outLabel}]`
        );
        prev = `[${outLabel}]`;
        offset = (Number(offset) + frameDur - transRaw).toFixed(3);
      }
      const inputsArgs = segFiles.flatMap((f) => ['-i', f]);
      concatArgs = [
        '-v', 'error', '-y',
        ...inputsArgs,
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
        '-filter_complex', filterParts.join(';'),
        '-map', prev,
        '-map', `${segFiles.length}:a`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-pix_fmt', 'yuv420p',
        '-shortest', '-c:a', 'aac', '-b:a', '64k',
        finalFile,
      ];
    } else {
      const listFile = path.join(dir, 'concat.txt');
      fs.writeFileSync(listFile, segFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
      concatArgs = [
        '-v', 'error', '-y',
        '-f', 'concat', '-safe', '0', '-i', listFile,
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
        '-map', '0:v', '-map', '1:a',
        '-c:v', 'copy',
        '-shortest', '-c:a', 'aac', '-b:a', '64k',
        finalFile,
      ];
    }

    const r2 = await runFfmpeg(ffmpeg, concatArgs, timeoutMs);
    if (!r2.ok) throw new Error(`视频拼接失败：${r2.error}${r2.stderr ? ' | ' + r2.stderr.slice(-400) : ''}`);

    const buffer = fs.readFileSync(finalFile);
    if (!buffer.length) throw new Error('合成结果为空文件');

    const seconds = useXfade
      ? +(list.length * frameDur - (list.length - 1) * transRaw).toFixed(2)
      : +(list.length * frameDur).toFixed(2);
    return {
      buffer,
      meta: {
        images: list.length,
        seconds,
        width,
        height,
        fps,
        transition: useXfade ? transRaw : 0,
        zoom: useZoom ? zoom : 0,
        bytes: buffer.length,
        engine: 'ffmpeg-slideshow',
      },
    };
  } finally {
    // 3. 无论成功失败都清临时目录
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

export default { imagesToVideo, SLIDESHOW_DEFAULTS };
