// 整函数搬出：generateSlideshowGifV2（64 行，原 src/bridge.js L5670~L5733）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGenerateSlideshowGifV2(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const imagesToVideo = deps.imagesToVideo;
  const crypto = deps.crypto;
  const path = deps.path;
  const transcodeVideoToGif = deps.transcodeVideoToGif;
  const STATE_DIR = deps.STATE_DIR;
  const generateImageViaAgnes = deps.generateImageViaAgnes;
  const pruneGeneratedImages = deps.pruneGeneratedImages;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const VIDEO_GEN = deps.VIDEO_GEN;
  const modelMediaLimits = deps.modelMediaLimits;
  const GENERATED_IMAGE_MAX_BYTES = deps.GENERATED_IMAGE_MAX_BYTES;
  const generatedImageStore = deps.generatedImageStore;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getCfg = deps.getCfg;

  async function generateSlideshowGifV2({ key, prompt }) {
    const text = String(prompt ?? '').trim();
    if (!text) throw new Error('prompt 不能为空');
    const started = Date.now();
    const frames = Math.max(3, Math.min(6, Number(getCfg().socialV2?.media?.videoGen?.slideshowFrames) || 4));
    const sec = Math.max(0.8, Math.min(4, Number(getCfg().socialV2?.media?.videoGen?.slideshowSecondsPerImage) || 1.6));
    const files = [];
    let prev = null;
    for (let i = 0; i < frames; i += 1) {
      // 分镜提示词：首帧原样；后续帧以前一帧为参考做 img2img，只推进动作，保持角色/镜头一致。
      const shotPrompt = i === 0
        ? `${text}. cinematic still frame, wide shot, clear subject`
        : `${text}. same character, same scene, same camera, the next moment of the action, subtle continuous motion`;
      const generated = await generateImageViaAgnes({
        key, prompt: shotPrompt, size: '1K',
        refImage: prev ? { buffer: fs.readFileSync(prev), mimeType: 'image/png' } : undefined,
      });
      files.push(fs.readFileSync(generated.file));
      prev = generated.file;
      log(`[slideshow] ${key} 第 ${i + 1}/${frames} 张分镜完成`);
    }

    // 合成 mp4（带 xfade 交叉溶解 + zoompan 缓慢推镜）
    const { buffer: mp4, meta } = await imagesToVideo(files, {
      secondsPerImage: sec,
      width: 720, height: 1280, fps: 24,
      transition: Math.min(0.5, sec * 0.25), zoom: 0.035,
      timeoutMs: 180000,
    });
    if (mp4.toString('ascii', 4, 8) !== 'ftyp') throw new Error('合成的 mp4 头不对');

    // 真 mp4 落盘保留（老大想要可播放原文件时有）
    const videoId = 'vid-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const mp4File = path.join(dir, videoId + '.mp4');
    fs.writeFileSync(mp4File, mp4);

    // 转 GIF（QQ 里自动循环播，体验优于点开 mp4）
    const gif = await transcodeVideoToGif(mp4, {
      maxWidth: VIDEO_GEN.gifWidth, fps: VIDEO_GEN.gifFps,
      maxSeconds: Math.max(6, Math.round(meta.seconds) + 1),
      maxBytes: VIDEO_GEN.gifMaxBytes,
      ffmpegPath: modelMediaLimits.ffmpegPath,
    });
    if (!gif.ok) throw new Error(`视频合成成功但转 GIF 失败：${gif.error}`);

    const imageId = 'gif-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const gifFile = path.join(dir, imageId + '.gif');
    fs.writeFileSync(gifFile, gif.buffer);
    if (fs.statSync(gifFile).size > GENERATED_IMAGE_MAX_BYTES) throw new Error('动图超过 20MB 已丢弃');
    generatedImageStore.set(imageId, {
      key, file: gifFile, prompt: text.slice(0, 200), createdAt: Date.now(),
      mode: 'slideshow', videoFile: mp4File, videoSeconds: meta.seconds,
    });
    pruneGeneratedImages();
    saveGeneratedIndex();
    const seconds = Math.round((Date.now() - started) / 1000);
    log(`[slideshow] ${key} 完成 ${imageId}（${meta.images} 张分镜/${meta.seconds}s，全程 ${seconds}s；mp4=${mp4File}）`);
    return {
      imageId, mode: 'slideshow', file: gifFile, videoFile: mp4File,
      seconds: meta.seconds, note: `这条是 ${meta.images} 张连续分镜合成的短视频（带转场和缓慢推镜），已转成 GIF 自动循环播放；原 mp4 也已留存。全程 ${seconds} 秒。用 qq_send_image 发送。`,
    };
  }

  return generateSlideshowGifV2;
}
