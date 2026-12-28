#!/usr/bin/env node
/**
 * 视频抽帧 CLI（ffmpeg 路径，WorkBuddy / 命令行通用）
 * 复用 src/video-frames.js，与 DSH 端同一套抽帧逻辑。
 *
 * 用法：
 *   node scripts/video-to-frames.mjs --video "D:/a.mp4" [--count 8] [--out D:/qq-bridge/tmp/vframes]
 *
 * 依赖 ffmpeg：优先 D:/qq-bridge/.bin/ffmpeg.exe → ffmpeg-static → 系统 PATH。
 * 若提示"未找到 ffmpeg"，把 ffmpeg.exe 放到 .bin/ 即可（此脚本不会自动联网装）。
 */

import path from 'node:path';
import fs from 'node:fs';
import { extractFrames, requireFfmpeg, VideoFramesError } from '../src/video-frames.js';

function parseArgs(argv) {
  const a = { video: '', count: 8, out: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--video') a.video = argv[++i];
    else if (argv[i] === '--count') a.count = parseInt(argv[++i], 10) || 8;
    else if (argv[i] === '--out') a.out = argv[++i];
  }
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.video || !fs.existsSync(args.video)) {
    console.error('用法: node scripts/video-to-frames.mjs --video <绝对路径> [--count 8] [--out <目录>]');
    process.exit(2);
  }
  try {
    const ffmpeg = await requireFfmpeg();
    console.log('[video-to-frames] ffmpeg = ' + ffmpeg);
    const { frames, metadata, outDir } = await extractFrames(path.resolve(args.video), {
      count: args.count,
      outDir: args.out ? path.resolve(args.out) : undefined,
    });
    console.log('[video-to-frames] metadata: duration=' + (metadata.durationSec ?? '?') + 's size=' + (metadata.width ?? '?') + 'x' + (metadata.height ?? '?') + ' audio=' + metadata.hasAudio);
    console.log('[video-to-frames] outDir=' + outDir + ' frames=' + frames.length);
    for (const f of frames) console.log(f);
    process.exit(0);
  } catch (e) {
    if (e instanceof VideoFramesError) {
      console.error('[video-to-frames] ' + e.message);
      process.exit(3);
    }
    console.error('[video-to-frames] 抽帧失败: ' + (e && e.message || e));
    process.exit(1);
  }
}

main();
