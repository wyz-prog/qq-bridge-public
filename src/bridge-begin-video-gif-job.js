// 整函数搬出：beginVideoGifJob（32 行，原 src/bridge.js L5373~L5404）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBeginVideoGifJob(deps) {
  const crypto = deps.crypto;
  const saveVideoJobs = deps.saveVideoJobs;
  const runVideoGifJob = deps.runVideoGifJob;
  const VIDEO_GEN = deps.VIDEO_GEN;
  const videoJobs = deps.videoJobs;
  const videoGenTimes = deps.videoGenTimes;
  const videoGenPending = deps.videoGenPending;

  function beginVideoGifJob(key, prompt) {
    if (!VIDEO_GEN.enabled) {
      throw new Error('视频模式动图已在配置里关闭（socialV2.media.videoGen.enabled=false）；改用连拍模式（不传 mode）画一张');
    }
    const textP = String(prompt ?? '').trim();
    if (!textP) throw new Error('prompt 不能为空');
    for (const job of videoJobs.values()) {
      if (job.key === key && job.status === 'running') return { job, reused: true };
    }
    // 配额只做「检查」，真正的记账在 generateVideoGifV2 拿到 task_id 之后（失败不占额度）。
    const nowJ = Date.now();
    const recentJ = (videoGenTimes.get(key) || []).filter((t) => nowJ - t < 600000);
    const pendingJ = videoGenPending.get(key) || 0;
    if (recentJ.length + pendingJ >= 2) throw new Error('视频动图 10 分钟最多 2 条（每条要几分钟），过一会儿再来；急的话用连拍模式');
    const job = {
      jobId: 'vg-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
      key,
      prompt: textP,
      status: 'running',
      imageId: null,
      seconds: null,
      error: null,
      createdAt: nowJ,
      finishedAt: null,
      noticePending: false,
      noticeShownAt: 0
    };
    videoJobs.set(job.jobId, job);
    saveVideoJobs();
    void runVideoGifJob(job);
    return { job, reused: false };
  }

  return beginVideoGifJob;
}
