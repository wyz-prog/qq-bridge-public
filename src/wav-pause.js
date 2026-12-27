/**
 * ── 停顿缩放（2026-11-03）──────────────────────────────────────────────
 *
 * 情绪不只体现在音高上，**换气节奏**的变化往往更明显：
 *   · 雀跃：句子连着往上冲，几乎不留空 —— 停顿短
 *   · 温柔：一句一顿，边说边看着你 —— 停顿长、留白多
 *   · 低落：话拖着走，说完还要愣一下 —— 停顿最长、尾音塌
 * GPT-SoVITS 自己给的停顿是随机的，不随情绪走。这里直接在音频上改。
 *
 * 只处理 api_v2 实际输出的格式（PCM16 / 单声道）；其他格式原样返回，
 * 绝不因为一个滤镜把整条语音搞坏。
 */

/** 解析 WAV 头，返回 fmt/data 信息；不是 PCM16 单声道就返回 null。 */
export function parseWav(buf) {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      data = { start: body, size: Math.min(size, buf.length - body) };
    }
    off = body + size + (size % 2);      // chunk 按偶数字节对齐
  }
  if (!fmt || !data) return null;
  if (fmt.audioFormat !== 1 || fmt.bits !== 16 || fmt.channels !== 1) return null;
  return { fmt, data };
}

/** 每帧 RMS 的 dB 值。frameMs 默认 10ms，够分辨换气口。 */
function frameDb(pcm, sampleRate, frameMs = 10) {
  const n = Math.max(1, Math.round(sampleRate * frameMs / 1000));
  const count = Math.floor(pcm.length / n);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    let sum = 0;
    const base = i * n;
    for (let j = 0; j < n; j += 1) {
      const v = pcm[base + j] / 32768;
      sum += v * v;
    }
    out[i] = 20 * Math.log10(Math.sqrt(sum / n) + 1e-8);
  }
  return out;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * p)))];
}

/**
 * 按比例缩放句内停顿。
 *
 * @param {Buffer} buf    api_v2 返回的 wav
 * @param {object} opts
 *   factor    停顿缩放系数：0.65 急促 / 1.0 原样 / 1.4 温柔留白
 *   minMs     多长的静音才算"停顿"（默认 120ms，短于此是正常辅音间隙，不动）
 *   minGapMs  缩放后单次停顿的下限（默认 60ms，再短就不像人说话了）
 *   maxGapMs  缩放后单次停顿的上限（默认 1200ms，再长像断线）
 * @returns {{buffer: Buffer, scaled: boolean, pauses: number, addedMs: number}}
 */
export function scalePauses(buf, { factor = 1, minMs = 120, minGapMs = 60, maxGapMs = 1200 } = {}) {
  const noop = { buffer: buf, scaled: false, pauses: 0, addedMs: 0 };
  if (!Buffer.isBuffer(buf) || !Number.isFinite(factor)) return noop;
  if (factor > 0.98 && factor < 1.02) return noop;

  const parsed = parseWav(buf);
  if (!parsed) return noop;
  const { fmt, data } = parsed;

  const samples = data.size >> 1;                       // 16bit = 2 字节
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) pcm[i] = buf.readInt16LE(data.start + i * 2);

  const fps = 100;                                      // 10ms 一帧
  const db = frameDb(pcm, fmt.sampleRate, 1000 / fps);
  if (db.length < 10) return noop;
  // 阈值跟着这段音频自己的动态走：比"响的部分"低 38dB 就算静音。
  // 固定阈值在不同音量下会失效（整段偏轻时把所有字都当静音）。
  const thr = percentile(db, 0.9) - 38;

  const frameSamples = Math.round(fmt.sampleRate / fps);
  const minFrames = Math.max(1, Math.round(minMs / (1000 / fps)));

  // 找出所有静音段（帧区间 → 采样区间）
  const gaps = [];
  let runStart = -1;
  for (let i = 0; i <= db.length; i += 1) {
    const quiet = i < db.length && db[i] < thr;
    if (quiet && runStart < 0) runStart = i;
    else if (!quiet && runStart >= 0) {
      const len = i - runStart;
      if (len >= minFrames) {
        gaps.push({ start: runStart * frameSamples, len: len * frameSamples });
      }
      runStart = -1;
    }
  }
  // 尾部静音（说完之后的空白）也算一段，情绪不同收尾留白也该不同
  if (runStart >= 0) {
    const len = db.length - runStart;
    if (len >= minFrames) gaps.push({ start: runStart * frameSamples, len: len * frameSamples });
  }
  if (!gaps.length) return { ...noop, scaled: true };

  const minS = Math.round(fmt.sampleRate * minGapMs / 1000);
  const maxS = Math.round(fmt.sampleRate * maxGapMs / 1000);

  // 重建：非静音原样拷贝，静音段按比例伸缩
  const chunks = [];
  let cursor = 0;
  let pauses = 0;
  let added = 0;

  for (const g of gaps) {
    // 静音前的正常音频
    if (g.start > cursor) chunks.push(pcm.subarray(cursor, g.start));
    const target = Math.max(minS, Math.min(maxS, Math.round(g.len * factor)));
    const seg = pcm.subarray(g.start, Math.min(samples, g.start + g.len));
    if (target <= seg.length) {
      chunks.push(seg.subarray(0, target));
    } else {
      // 变长：先把原静音铺一遍，不足的部分用 2ms 淡入淡出的小段补，
      // 避免在静音里插入突变的电平（会有"咔"的一声）。
      chunks.push(seg);
      let need = target - seg.length;
      const fade = Math.min(Math.round(fmt.sampleRate * 0.002), seg.length);
      while (need > 0) {
        const take = Math.min(seg.length, need);
        const piece = new Int16Array(take);
        const ramp = Math.min(fade, take);
        for (let i = 0; i < take; i += 1) {
          let v = seg[i] || 0;
          if (i < ramp) v = Math.round(v * (i / ramp));
          else if (i > take - ramp) v = Math.round(v * ((take - i) / ramp));
          piece[i] = v;
        }
        chunks.push(piece);
        need -= take;
      }
    }
    pauses += 1;
    added += target - seg.length;
    cursor = Math.min(samples, g.start + g.len);
  }
  if (cursor < samples) chunks.push(pcm.subarray(cursor));

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const merged = new Int16Array(total);
  let w = 0;
  for (const c of chunks) { merged.set(c, w); w += c.length; }

  // 拼回 wav：只改 data 长度与 RIFF 总长，头其余部分照抄
  const header = Buffer.from(buf.subarray(0, data.start));
  const outBuf = Buffer.alloc(data.start + merged.length * 2);
  header.copy(outBuf, 0);
  for (let i = 0; i < merged.length; i += 1) outBuf.writeInt16LE(merged[i], data.start + i * 2);
  outBuf.writeUInt32LE(merged.length * 2, data.start - 4);          // data chunk size
  outBuf.writeUInt32LE(outBuf.length - 8, 4);                       // RIFF size

  return { buffer: outBuf, scaled: true, pauses, addedMs: Math.round(added / fmt.sampleRate * 1000) };
}

/**
 * 读 wav 时长（毫秒）。给"吞字检测"用：合成结果短得离谱时说明模型漏念了。
 *
 * 复用 parseWav 的解析，所以同样只认 PCM16 单声道（api_v2 的唯一输出格式）；
 * 别的格式返回 null，调用方应当**当作"无法判断"而放行**——宁可漏检，
 * 也不能因为量不出时长就把一条正常的语音拦下来。
 */
export function wavDurationMs(buf) {
  const parsed = parseWav(buf);
  if (!parsed) return null;
  const { fmt, data } = parsed;
  const bytesPerSample = fmt.bits / 8;
  const frames = data.size / (bytesPerSample * fmt.channels);
  if (!Number.isFinite(frames) || frames <= 0 || !fmt.sampleRate) return null;
  return Math.round((frames / fmt.sampleRate) * 1000);
}
