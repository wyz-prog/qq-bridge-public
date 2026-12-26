/**
 * DSH 视频理解（让小吉能"看"视频）
 *
 * 【设计，与 voice-asr.js 同级、与图片管线对齐】
 * - 视频字节复用 bridge 已有的 fetchMediaData / findMessageMedia（非 face 媒体统一走
 *   fetchOneBotImage 拿字节，视频天然支持），不另造下载通道。
 * - 抽出的帧 PNG 作为 image 部件（type:'image'）喂进已有的 convertImagesToText → vision，
 *   与图片走完全相同的识别/直读逻辑，不重复造 vision 调用。
 * - 自动消息流里视频仍渲染成 [视频] 占位（和图片一致，不每帧烧 token）；由 buildVideoNudge
 *   提示小吉用 qq_get_message_video_frames 主动看（和 buildImageNudge 同一套路）。
 *
 * 【硬依赖 ffmpeg】见 video-frames.js。ffmpeg 缺失时视频MediaToImageParts 抛错，
 * 调用方降级成"看不到视频"，绝不阻断整轮消息。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractFrames, framesToBase64, VideoFramesError,
  detectSceneCuts, extractFramesAtTimes, extractAudio, extractAudioChunks
} from './video-frames.js';
import { transcribeAudioBuffer, describeAudioTone } from './voice-asr.js';

// 从一条消息的 media 列表里挑出视频媒体（优先 kind==='video'，否则兜底第一个非图非表情）。
export function pickBestVideoMedia(mediaList) {
  const list = Array.isArray(mediaList) ? mediaList : [];
  const v = list.find((m) => m && m.kind === 'video');
  if (v) return v;
  // 兜底：有的上游把视频标成其他 kind 但带 url/file 且是视频扩展名
  const fallback = list.find((m) => m && m.kind !== 'face' && m.kind !== 'image' && m.kind !== 'sticker'
    && /\.(mp4|webm|mov|m4v|avi)(\?|$)/i.test(String(m.url || m.file || '')));
  return fallback || null;
}

// 核心：视频字节 → 抽帧 → image 部件（与 fetchMediaData 返回的图片 shape 对齐）。
// videoBuffer: Buffer；返回 [{ index, kind:'video-frame', name, mimeType:'image/jpeg', data: base64 }]
export async function videoMediaToImageParts({
  videoBuffer, log, frameCount = 8, tokenBudget = 15000, maxCutFrames = 8,
} = {}) {
  if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
    throw new VideoFramesError('视频字节为空，无法抽帧');
  }
  const logLine = typeof log === 'function' ? log : () => {};
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vq-src-'));
  const src = path.join(tmp, 'video.mp4');
  await fs.promises.writeFile(src, videoBuffer);
  try {
    // ① 均匀打底：按 video-frames.js 的自适应采样（count 退化成最低帧数）。
    // reserveFrames 把"稍后补的切点帧"也算进规划名额，否则均匀帧会先把预算吃光。
    // outDir 必须落在 tmp 内：落在系统临时区就逃出了下面的 rm(tmp) 清理，每次调用漏一个空目录。
    const { frames, metadata, times: frameTimes, plan } = await extractFrames(src, {
      count: frameCount, tokenBudget, reserveFrames: maxCutFrames,
      outDir: path.join(tmp, 'frames'),
    });
    const dur = metadata.durationSec || 0;
    // 时间戳用 extractFrames 返回的真实抽取时刻（帧失败时与 frames 一一对应），
    // 不再按 frames.length 反推——反推会在有帧失败时整体错位（11-26 修复）。
    const tAt = (i) => (Array.isArray(frameTimes) && frameTimes[i] != null)
      ? frameTimes[i]
      : (dur > 0 ? (dur * (i + 0.5)) / frames.length : i + 0.5);
    if (plan) {
      logLine(`抽帧尺寸 ${plan.width || '?'}×${plan.height || '?'}`
        + `（每帧约 ${plan.tokenPerFrame || '?'} token，均匀 ${frames.length} 帧占 ${plan.uniformTokens || '?'}`
        + `，预留 ${plan.reservedFrames ?? 0} 个切点名额，合计上限 ${plan.budget}）`
        + (plan.note ? `⚠ ${plan.note}` : ''));
    }

    // ② 场景切点补帧：ffmpeg scdet 找镜头切换，切点各补 1 帧；与均匀帧按最小间隔去重。
    // 切点帧走**和均匀帧同一个 plan**：同尺寸才好比较，且不需要再探一次元数据。
    // 数量封顶 maxCutFrames：均匀帧已吃掉整份预算，切点是"额外加餐"，
    // 不设上限的话 24 个切点能再多烧一半 token。
    let cutFrames = [];
    try {
      const ff = await import('./video-frames.js').then((m) => m.resolveFfmpeg());
      const cuts = await detectSceneCuts(src, { ffmpeg: ff, threshold: 10, limit: 24 });
      const uniformTimes = frames.map((p, i) => tAt(i));
      // 每个切点取两帧：切点后（新镜头第一帧）+ 切点前 0.5s（旧镜头最后一帧）。
      // 只取切点后等于"只记新镜头"，旧镜头整段内容在时间轴上就是空白——
      // 抖音快剪里一个镜头常常只有 1-2 秒，漏掉前帧等于整段没看。
      const candidates = [];
      for (const c of cuts) {
        if (c.time > 0.2) candidates.push({ t: Number((c.time - 0.5).toFixed(2)), ofCut: c.time });
        candidates.push({ t: Number(c.time.toFixed(2)), ofCut: c.time });
      }
      const picked = [];
      for (const cand of candidates) {
        const t = cand.t;
        if (!(t >= 0) || t > (dur > 0 ? dur - 0.05 : t + 1)) continue;
        // 0.8s 内已有均匀帧就跳过，避免同一画面重复烧 token
        if (uniformTimes.some((u) => Math.abs(u - t) <= 0.8)) continue;
        // 与已选切点帧去重，但**不与同一个切点的那半帧比**：切点前/后本来就只差 0.5s，
        // 混在一起比会让后帧永远被前帧挤掉，等于每个切点只剩一帧（11-26 实测只剩 2/6）。
        if (picked.some((p) => p.ofCut !== cand.ofCut && Math.abs(p.t - t) <= 0.8)) continue;
        picked.push(cand);
        if (picked.length >= Math.max(0, maxCutFrames)) break;
      }
      const need = picked.map((p) => p.t);
      if (need.length) cutFrames = await extractFramesAtTimes(src, need, { ffmpeg: ff, outDir: path.join(tmp, 'cuts'), plan });
      if (cutFrames.length) {
        logLine(`视频场景切点补帧 ${cutFrames.length} 张（切点 ${cuts.length} 个，封顶 ${maxCutFrames}）`);
      }
    } catch (e) {
      logLine(`场景检测降级为纯均匀抽帧：${e?.message || e}`);
    }

    // 合并均匀帧 + 切点帧，按时间排序，统一转 base64 并带时间戳
    const all = [
      ...frames.map((p, i) => ({ path: p, time: tAt(i), cut: false })),
      ...cutFrames.map((f) => ({ ...f, cut: true })),
    ].sort((a, b) => a.time - b.time);
    const b64 = await framesToBase64(all.map((f) => f.path));
    const parts = b64.map((f, i) => ({
      index: i + 1,
      kind: 'video-frame',
      name: `视频帧#${i + 1}@${all[i].time.toFixed(1)}s${all[i].cut ? '·切点' : ''}`,
      time: Number(all[i].time.toFixed(1)),
      isSceneCut: all[i].cut,
      mimeType: 'image/jpeg',
      data: f.base64,
      // 每帧 token 估算随部件带出，方便上层/日志核对"这次到底花了多少"
      tokenEstimate: plan?.tokenPerFrame ?? null,
      videoMeta: metadata,
    }));
    // 实际总账（均匀 + 切点，切点帧复用同一 plan 所以单价相同）
    const actualTokens = (plan?.tokenPerFrame || 0) * parts.length;
    if (plan) {
      logLine(`视觉 token 实占约 ${actualTokens}（${parts.length} 帧，预算 ${plan.budget}）`
        + (actualTokens > plan.budget ? ' ⚠ 超预算' : ''));
    }

    // ③ 音轨：三路并行。
    //    - ASR 分段转写：短视频整段、长视频切段（每段带 [起–止] 时间区间，好和帧对齐）；
    //    - omni 听感：只吃整段音频，给"怎么说的"（情绪/语速/有无背景声）。
    // 听感按长度设闸：omni 吃整段音频，2 分钟的口播音频体积远超语音消息，
    // 超 90 秒直接不发（省一次必失败的贵调用），只靠 ASR 的文本。
    try {
      const wantTone = !(dur > 90);
      const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

      // 整段音频：听感必须要；45 秒以内 ASR 也直接用它，不必再切
      let fullBuf = null;
      if (wantTone || dur <= 45) {
        const audio = await extractAudio(src, { outDir: path.join(tmp, 'audio') });
        if (audio) fullBuf = await fs.promises.readFile(audio.path);
      }

      // 切段（仅长视频）：段数封顶 8，每段至少 20 秒
      let chunks = [];
      if (dur > 45) {
        try {
          chunks = await extractAudioChunks(src, {
            outDir: path.join(tmp, 'audio-chunks'), durationSec: dur, chunkSec: 40, maxChunks: 8,
          });
        } catch { /* 切段失败就退回整段 */ }
      }

      const toneP = (wantTone && fullBuf)
        ? describeAudioTone(fullBuf, { log: logLine })
        : Promise.resolve({ ok: false, error: wantTone ? '无音轨' : '视频过长，跳过听感' });

      // 分段转写：并行但有并发上限（4），避免长视频一次打 8 个 ASR 请求把配额打满
      const asrP = (async () => {
        if (chunks.length >= 2) {
          const lines = new Array(chunks.length).fill('');
          let cursor = 0;
          const worker = async () => {
            while (cursor < chunks.length) {
              const i = cursor++;
              const c = chunks[i];
              try {
                const b = await fs.promises.readFile(c.path);
                const r = await transcribeAudioBuffer(b, { log: () => {} });
                if (r.ok && r.text) lines[i] = `[${mmss(c.start)}–${mmss(c.end)}] ${r.text.trim()}`;
              } catch { /* 单段失败留空，不影响其他段 */ }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, worker));
          const got = lines.filter(Boolean);
          // 至少一半的段有内容才算分段成功，否则退回整段（避免只转出两句话还标了时间轴）
          if (got.length >= Math.ceil(chunks.length / 2)) {
            return { ok: true, text: got.join('\n'), mode: 'chunked' };
          }
        }
        if (fullBuf) {
          const r = await transcribeAudioBuffer(fullBuf, { log: logLine });
          return { ok: !!(r.ok && r.text), text: (r.text || '').trim(), mode: 'full' };
        }
        return { ok: false, text: '', mode: 'none' };
      })();

      const [asrR, toneR] = await Promise.all([asrP, toneP]);

      if (asrR.ok && asrR.text) {
        parts.push({
          index: parts.length + 1,
          kind: 'video-transcript',
          name: asrR.mode === 'chunked' ? '视频音轨转写（分段带时间）' : '视频音轨转写',
          mimeType: 'text/plain',
          text: `【视频口播·音轨转写】${asrR.text}`,
          videoMeta: metadata,
        });
        logLine(`视频音轨转写成功 ${asrR.text.length} 字（${asrR.mode === 'chunked' ? `分段 ${chunks.length} 段` : '整段'}）`);
      }
      if (toneR.ok && toneR.tone) {
        parts.push({
          index: parts.length + 1,
          kind: 'video-tone',
          name: '视频声音听感',
          mimeType: 'text/plain',
          text: `【视频声音·听感】${toneR.tone}`,
          videoMeta: metadata,
        });
        logLine(`视频听感成功：${toneR.tone}`);
      } else if (wantTone) {
        logLine(`视频听感降级：${toneR.error || '无结果'}`);
      }
    } catch (e) {
      logLine(`视频音轨处理降级：${e?.message || e}`);
    }

    // 清理磁盘副本（base64 已在内存）
    for (const f of all) { try { await fs.promises.rm(f.path); } catch {} }
    try { await fs.promises.rm(tmp, { recursive: true, force: true }); } catch {}
    return parts;
  } catch (e) {
    try { await fs.promises.rm(tmp, { recursive: true, force: true }); } catch {}
    throw e;
  }
}

// 视频提示（和 buildImageNudge 同一套路）：最近有视频且没看过时，提示小吉用工具看。
// 签名与 buildImageNudge(key, st) 对齐，st.recentMessages 为近期消息数组。
export function buildVideoNudge(key, st, { maxFrames = 3, windowMs = 30 * 60 * 1000 } = {}) {
  const recentMessages = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
  const now = Date.now();
  const withVideo = recentMessages
    .filter((m) => m && m.hasMedia && !m.isSelf && now - Number(m.time || 0) < windowMs)
    .slice(-maxFrames);
  if (!withVideo.length) return '';
  const lines = withVideo.map((m) => {
    const ago = Math.max(1, Math.round((now - Number(m.time || now)) / 60000));
    const text = String(m.tail || m.text || '').replace(/\[(图片|表情|语音|视频|文件)[^\]]*\]/g, '').trim();
    return `- seq ${m.seq}${m.sender ? `（${m.sender}）` : ''}，${ago} 分钟前${text ? `：${text.slice(0, 16)}` : ''}`;
  });
  return [
    '【最近有视频】这几条消息带了视频，你还没看过内容：',
    ...lines,
    '想看就用 qq_tool_call({name:"qq_get_message_video_frames", arguments:{key:…, messageId:seq}}) 把视频抽帧调出来看（会抽若干关键帧当图片喂给你）；偶尔显示「无视频」是 QQ 没下发这条视频，别猜内容、也别让人重发。不看也行，但别当它们不存在。',
  ].join('\n') + '\n\n';
}
