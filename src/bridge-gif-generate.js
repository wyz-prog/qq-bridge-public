// 整函数搬出：generateGifV2（74 行，原 src/bridge.js L5845~L5918）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGenerateGifV2(deps) {
  const log = deps.log;
  const fs = deps.fs;
  const crypto = deps.crypto;
  const path = deps.path;
  const STATE_DIR = deps.STATE_DIR;
  const ensureGeneratedIndexLoaded = deps.ensureGeneratedIndexLoaded;
  const generateImageViaAgnes = deps.generateImageViaAgnes;
  const pruneGeneratedImages = deps.pruneGeneratedImages;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const fallbackBurstTimes = deps.fallbackBurstTimes;
  const imageGenTimes = deps.imageGenTimes;
  const GIF_FRAME_PROMPTS = deps.GIF_FRAME_PROMPTS;
  const generatedImageStore = deps.generatedImageStore;
  const GENERATED_IMAGE_MAX_BYTES = deps.GENERATED_IMAGE_MAX_BYTES;

  async function generateGifV2({ key, prompt, frames = 3, delayMs = 200, meter = 'image' }) {
    ensureGeneratedIndexLoaded();
    const n = Math.min(4, Math.max(2, Number(frames) || 3));
    const nowG = Date.now();
    if (meter === 'fallback') {
      // 视频降级专用：不写 imageGenTimes，改记 fallbackBurstTimes（每小时 2 次）。
      const fb = (fallbackBurstTimes.get(key) || []).filter((t) => nowG - t < 3600000);
      if (fb.length >= 2) {
        throw new Error('连拍降级的额度也用完了（每小时最多 2 次），过一会儿再画');
      }
      fb.push(nowG);
      fallbackBurstTimes.set(key, fb);
      log(`[image] ${key} 降级连拍不占画图额度（本小时第 ${fb.length}/2 次）`);
    } else {
      const times = imageGenTimes.get(key) || [];
      // 只按 10 分钟总预算放行（≤8 张），允许 4 帧：一条动图是原子动作，
      // 不该被「每分钟 3 张」卡死（4 帧 > 3，旧逻辑下 4 帧永远画不出来）。
      const recentTenMin = times.filter((t) => nowG - t < 600000).length;
      if (recentTenMin + n > 8) {
        throw new Error(`动图要连画 ${n} 帧（每帧都算一张图），画图额度不够了（每 10 分钟最多 8 张），过一会儿再来`);
      }
      times.push(...Array.from({ length: n }, () => nowG));
      imageGenTimes.set(key, times.filter((t) => nowG - t < 600000));
    }

    const made = [];
    let refImage = null;
    for (let i = 0; i < n; i++) {
      const p = `${prompt}${GIF_FRAME_PROMPTS[Math.min(i, GIF_FRAME_PROMPTS.length - 1)]}`;
      const r = await generateImageViaAgnes({ key, prompt: p, size: '1K', ratio: '1:1', refImage });
      const entry = generatedImageStore.get(r.imageId);
      if (!entry) throw new Error(`第 ${i + 1} 帧生成结果丢失`);
      made.push(entry.file);
      refImage = { buffer: fs.readFileSync(entry.file), mimeType: 'image/png' };
      log(`[image] GIF 第 ${i + 1}/${n} 帧完成 ${r.imageId}`);
    }

    // 合成：统一缩到 512×512 → RGBA → gifenc 写出。
    // **全局调色板**：所有帧的 RGBA 拼起来一次性量化出一张 256 色板，再逐帧套用，
    // 避免逐帧独立量化导致的颜色跳变/闪烁（每帧各算各的调色板，相邻帧同色区会忽明忽暗）。
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const GIF_SIZE = 512;
    const framesRGBA = [];
    for (const file of made) {
      const img = await loadImage(file);
      const canvas = createCanvas(GIF_SIZE, GIF_SIZE);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, GIF_SIZE, GIF_SIZE);
      framesRGBA.push(ctx.getImageData(0, 0, GIF_SIZE, GIF_SIZE).data);
    }
    const totalLen = framesRGBA.reduce((sum, d) => sum + d.length, 0);
    const combined = new Uint8Array(totalLen);
    let off = 0;
    for (const d of framesRGBA) { combined.set(d, off); off += d.length; }
    const palette = quantize(combined, 256);
    const delay = Math.max(80, Math.min(2000, Number(delayMs) || 200));
    const gif = GIFEncoder();
    for (const rgba of framesRGBA) {
      gif.writeFrame(applyPalette(rgba, palette), GIF_SIZE, GIF_SIZE, { palette, delay });
    }
    gif.finish();

    const imageId = 'gif-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, imageId + '.gif');
    fs.writeFileSync(file, Buffer.from(gif.bytes()));
    if (fs.statSync(file).size > GENERATED_IMAGE_MAX_BYTES) throw new Error('动图超过 20MB 已丢弃，把动作写简单点再试');
    generatedImageStore.set(imageId, { key, file, prompt: String(prompt).slice(0, 200), createdAt: Date.now() });
    pruneGeneratedImages();
    saveGeneratedIndex();
    return { imageId, frames: n, file };
  }

  return generateGifV2;
}
