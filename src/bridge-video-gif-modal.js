// 整函数搬出：generateVideoGifViaModal（97 行，原 src/bridge.js L6196~L6292）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createGenerateVideoGifViaModal(deps) {
  const STATE_DIR = deps.STATE_DIR;
  const log = deps.log;
  const transcodeVideoToGif = deps.transcodeVideoToGif;
  const readModalVideoConfig = deps.readModalVideoConfig;
  const modalQuotaState = deps.modalQuotaState;
  const bumpModalUsage = deps.bumpModalUsage;
  const pruneGeneratedImages = deps.pruneGeneratedImages;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const VIDEO_GEN = deps.VIDEO_GEN;
  const modelMediaLimits = deps.modelMediaLimits;
  const generatedImageStore = deps.generatedImageStore;

  async function generateVideoGifViaModal({ key, prompt }) {
    const text = String(prompt ?? '').trim();
    if (!text) throw new Error('prompt 不能为空');
    const cfg = readModalVideoConfig();
    if (!cfg) throw new Error('未配置 Modal 渠道（缺 state/modal-video.json）');
    const quota = modalQuotaState(cfg);
    if (quota.remaining <= 0) {
      throw new Error(`Modal 月度额度已用完（${quota.used}/${quota.limit}），本月隔离`);
    }
    const started = Date.now();
    // 2026-11-16：经 cloudflared / Cloudflare 隧道，单请求超过 100 秒一定 524，
    // 而出片本身要 1~3 分钟 → 必须「提交 → 轮询 → 取文件」三段式。
    // 端点由 cfg.endpoint 派生：把结尾的 /video 去掉就是 base。
    const payload = { prompt: text.slice(0, 800), seconds: 5, height: 480, width: 704, steps: 30 };
    const base = String(cfg.endpoint || '').replace(/\/+$/, '').replace(/\/video$/, '');
    const postJson = (url) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000)
    });
    let resp = null;
    try {
      resp = await postJson(`${base}/video/async`);
    } catch (error) {
      // 连请求都没打出去（网络/地址错），GPU 没起来，不计次数
      throw new Error(`Modal 请求发不出去：${error?.message ?? error}`);
    }
    let mp4 = null;
    if (resp.status === 404) {
      // 老版服务（只有同步 /video）：退回同步调用。直连能用，过隧道大概率 524。
      try {
        resp = await fetch(cfg.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(600000)
        });
      } catch (error) {
        throw new Error(`Modal 请求发不出去：${error?.message ?? error}`);
      }
      bumpModalUsage(cfg, quota);
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Modal 拒绝：HTTP ${resp.status} ${String(body).slice(0, 120)}`);
      }
      mp4 = Buffer.from(await resp.arrayBuffer());
    } else {
      bumpModalUsage(cfg, quota);
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Modal 拒绝：HTTP ${resp.status} ${String(body).slice(0, 120)}`);
      }
      const submitted = await resp.json().catch(() => ({}));
      const jobId = submitted?.jobId;
      if (!jobId) throw new Error(`Modal 受理失败：没拿到 jobId（${JSON.stringify(submitted).slice(0, 120)}）`);
      const deadline = Date.now() + 15 * 60 * 1000;
      let state = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5000));
        const st = await fetch(`${base}/video/job/${jobId}`, { signal: AbortSignal.timeout(30000) }).catch(() => null);
        if (!st || !st.ok) continue;
        state = await st.json().catch(() => null);
        if (!state) continue;
        if (state.status === 'done') break;
        if (state.status === 'error') throw new Error(`Modal 出片失败：${state.error || '未知错误'}`);
      }
      if (!state || state.status !== 'done') throw new Error('Modal 出片超时（15 分钟内没完成）');
      const f = await fetch(`${base}/video/job/${jobId}/file`, { signal: AbortSignal.timeout(180000) });
      if (!f.ok) throw new Error(`Modal 取片失败：HTTP ${f.status}`);
      mp4 = Buffer.from(await f.arrayBuffer());
      log(`[video-gen] Modal 异步出片完成 ${jobId}（${state.note || ''}，轮询 ${Math.round((Date.now() - started) / 1000)}s）`);
    }
    if (mp4.length < 1024 || mp4.toString('ascii', 4, 8) !== 'ftyp') {
      throw new Error(`Modal 返回的不是有效 MP4（${mp4.length} 字节）`);
    }
    const gif = await transcodeVideoToGif(mp4, {
      maxWidth: VIDEO_GEN.gifWidth,
      fps: VIDEO_GEN.gifFps,
      maxSeconds: VIDEO_GEN.maxSeconds,
      maxBytes: VIDEO_GEN.gifMaxBytes,
      ffmpegPath: modelMediaLimits.ffmpegPath
    });
    if (!gif.ok) throw new Error(`Modal 视频转 GIF 失败：${gif.error}`);

    const imageId = 'gif-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, imageId + '.gif');
    fs.writeFileSync(file, gif.buffer);
    generatedImageStore.set(imageId, { key, file, prompt: text.slice(0, 200), createdAt: Date.now(), mode: 'video' });
    pruneGeneratedImages();
    saveGeneratedIndex();
    const seconds = Math.round((Date.now() - started) / 1000);
    log(`[video-gen] ${key} Modal 渠道完成 ${imageId}（${gif.note}，全程 ${seconds}s，本月 ${quota.used + 1}/${quota.limit}）`);
    return { imageId, file, seconds, gif: gif.note };
  }

  return generateVideoGifViaModal;
}
