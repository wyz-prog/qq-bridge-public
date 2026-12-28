// 整函数搬出：generateVideoGifViaZhipu（90 行，原 src/bridge.js L6149~L6238）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createGenerateVideoGifViaZhipu(deps) {
  const log = deps.log;
  const transcodeVideoToGif = deps.transcodeVideoToGif;
  const pruneGeneratedImages = deps.pruneGeneratedImages;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const ZHIPU_VIDEO = deps.ZHIPU_VIDEO;
  const VIDEO_GEN = deps.VIDEO_GEN;
  const modelMediaLimits = deps.modelMediaLimits;
  const generatedImageStore = deps.generatedImageStore;
  const sleep = deps.sleep;
  const STATE_DIR = deps.STATE_DIR;
  const readCredential = deps.readCredential;

  async function generateVideoGifViaZhipu({ key, prompt }) {
    const text = String(prompt ?? '').trim();
    if (!text) throw new Error('prompt 不能为空');
    const apiKey = readCredential('ZHIPU_API_KEY');
    if (!apiKey) throw new Error('智谱 key 不可用（ZHIPU_API_KEY 环境变量与 .credentials.yaml 都没有）');
    const started = Date.now();
    const auth = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

    const resp = await (async () => {
      // 免费档高峰期会回 429「该模型当前访问量过大」，和 Agnes 的队列满同源但不同队。
      // 退避 5/15 秒各重试一次：实测同一分钟内重试常能挤进去，等太久又不如直接转连拍。
      let last = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) await sleep(attempt === 1 ? 5000 : 15000);
        const r = await fetch(ZHIPU_VIDEO.endpoint, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({
            model: ZHIPU_VIDEO.model,
            prompt: text.slice(0, 800),
            quality: 'speed',
            with_audio: false,
            size: ZHIPU_VIDEO.size,
            fps: ZHIPU_VIDEO.fps
          }),
          signal: AbortSignal.timeout(60000)
        });
        last = r;
        if (r.status !== 429 && r.status !== 503) return r;
        log(`[video-gen] ${key} 智谱下单第 ${attempt + 1} 次被限流（HTTP ${r.status}），稍后重试`);
      }
      return last;
    })();
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(`智谱视频接口拒绝：HTTP ${resp.status} ${String(data?.error?.message ?? data?.message ?? '').slice(0, 120)}`);
    }
    const taskId = data?.id || data?.task_id || data?.data?.id;
    if (!taskId) throw new Error('智谱视频接口没返回任务 ID');
    log(`[video-gen] ${key} 智谱备用渠道已下单 ${taskId}（${ZHIPU_VIDEO.model}）`);

    // 轮询：SUCCESS/FAIL 之外（PROCESSING/queued）继续等，超时算失败。
    const deadline = started + ZHIPU_VIDEO.timeoutMs;
    let url = '';
    while (Date.now() < deadline) {
      await sleep(ZHIPU_VIDEO.pollIntervalMs);
      const pr = await fetch(ZHIPU_VIDEO.resultEndpoint + encodeURIComponent(taskId), {
        headers: auth,
        signal: AbortSignal.timeout(30000)
      });
      const pd = await pr.json().catch(() => null);
      const status = String(pd?.task_status ?? pd?.status ?? '').toUpperCase();
      if (status === 'SUCCESS') {
        url = pd?.video_result?.[0]?.url || pd?.video_result?.url || pd?.url || '';
        if (!url) throw new Error('智谱任务成功但没给视频地址');
        break;
      }
      if (status === 'FAIL') {
        throw new Error(`智谱视频任务失败：${String(pd?.error?.message ?? pd?.message ?? '未知原因').slice(0, 120)}`);
      }
    }
    if (!url) throw new Error(`智谱视频任务超时（等了 ${Math.round((Date.now() - started) / 1000)} 秒）`);

    const dl = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!dl.ok) throw new Error(`下载智谱视频失败：HTTP ${dl.status}`);
    const mp4 = Buffer.from(await dl.arrayBuffer());
    if (mp4.length < 1024 || mp4.toString('ascii', 4, 8) !== 'ftyp') {
      throw new Error(`智谱下载到的不是有效 MP4（${mp4.length} 字节）`);
    }
    const gif = await transcodeVideoToGif(mp4, {
      maxWidth: VIDEO_GEN.gifWidth,
      fps: VIDEO_GEN.gifFps,
      maxSeconds: VIDEO_GEN.maxSeconds,
      maxBytes: VIDEO_GEN.gifMaxBytes,
      ffmpegPath: modelMediaLimits.ffmpegPath
    });
    if (!gif.ok) throw new Error(`智谱视频转 GIF 失败：${gif.error}`);

    const imageId = 'gif-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, imageId + '.gif');
    fs.writeFileSync(file, gif.buffer);
    generatedImageStore.set(imageId, { key, file, prompt: text.slice(0, 200), createdAt: Date.now(), mode: 'video' });
    pruneGeneratedImages();
    saveGeneratedIndex();
    const seconds = Math.round((Date.now() - started) / 1000);
    log(`[video-gen] ${key} 智谱备用渠道完成 ${imageId}（${gif.note}，全程 ${seconds}s）`);
    return { imageId, file, seconds, gif: gif.note };
  }

  return generateVideoGifViaZhipu;
}
