// 整函数搬出：runVideoGifJob（91 行，原 src/bridge.js L6754~L6844）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRunVideoGifJob(deps) {
  const log = deps.log;
  const appendActivity = deps.appendActivity;
  const generateVideoGifV2 = deps.generateVideoGifV2;
  const deliverGeneratedImageV2 = deps.deliverGeneratedImageV2;
  const generateVideoGifViaZhipu = deps.generateVideoGifViaZhipu;
  const generateVideoGifViaModal = deps.generateVideoGifViaModal;
  const generateGifV2 = deps.generateGifV2;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const pruneVideoJobs = deps.pruneVideoJobs;
  const saveVideoJobs = deps.saveVideoJobs;

  async function runVideoGifJob(job) {
    try {
      const result = await generateVideoGifV2({ key: job.key, prompt: job.prompt, asyncMode: true });
      job.imageId = result.imageId;
      job.seconds = result.seconds;
      await deliverGeneratedImageV2(job.key, result.imageId);
      job.status = 'done';
      job.finishedAt = Date.now();
      job.noticePending = true; // 下一轮唤醒时把「已自动发出」告诉她，免得再调 qq_send_image
      job.noticeShownAt = 0;    // 重新计时：允许立刻展示一次
      log(`[video-gen] ${job.key} 异步任务完成 ${result.imageId}（${result.seconds}s），已自动发送`);
      appendActivity(`${job.key} [video] 异步视频动图已发送：${result.imageId}`);
    } catch (error) {
      const agnesError = String(error?.message ?? error);
      job.error = agnesError;
      log(`[video-gen] ${job.key} Agnes 渠道失败：${agnesError.slice(0, 120)}`);
      appendActivity(`${job.key} [video] Agnes 视频动图失败：${agnesError.slice(0, 120)}`);

      // ① 备用厂商：智谱 CogVideoX-Flash（独立队列，Agnes 堵死时仍可能出片）
      try {
        const alt = await generateVideoGifViaZhipu({ key: job.key, prompt: job.prompt });
        await deliverGeneratedImageV2(job.key, alt.imageId);
        job.status = 'done';
        job.provider = 'zhipu';
        job.imageId = alt.imageId;
        job.seconds = alt.seconds;
        job.error = '';
        job.finishedAt = Date.now();
        job.noticePending = true;
        job.noticeShownAt = 0;
        log(`[video-gen] ${job.key} 已切换到智谱备用渠道完成 ${alt.imageId}（${alt.seconds}s），已自动发送`);
        appendActivity(`${job.key} [video] Agnes 失败，智谱备用渠道出片并发送：${alt.imageId}`);
        return;
      } catch (altError) {
        log(`[video-gen] ${job.key} 智谱备用渠道也失败：${String(altError?.message ?? altError).slice(0, 160)}`);
        appendActivity(`${job.key} [video] 智谱备用渠道也失败：${String(altError?.message ?? altError).slice(0, 120)}`);
      }

      // ② 自建渠道：Modal 上的 Wan2.2-TI2V-5B（自己的 GPU，不跟别人抢队列）
      try {
        const mine = await generateVideoGifViaModal({ key: job.key, prompt: job.prompt });
        await deliverGeneratedImageV2(job.key, mine.imageId);
        job.status = 'done';
        job.provider = 'modal';
        job.imageId = mine.imageId;
        job.seconds = mine.seconds;
        job.error = '';
        job.finishedAt = Date.now();
        job.noticePending = true;
        job.noticeShownAt = 0;
        log(`[video-gen] ${job.key} 已切换到 Modal 自建渠道完成 ${mine.imageId}（${mine.seconds}s），已自动发送`);
        appendActivity(`${job.key} [video] 两条云端都失败，Modal 自建渠道出片并发送：${mine.imageId}`);
        return;
      } catch (modalError) {
        log(`[video-gen] ${job.key} Modal 渠道没成：${String(modalError?.message ?? modalError).slice(0, 160)}`);
        appendActivity(`${job.key} [video] Modal 渠道没成：${String(modalError?.message ?? modalError).slice(0, 120)}`);
      }

      // ③ 最后兜底：连拍（2~4 张静图 + 本地合成），几秒出图、不依赖任何上游视频队列。
      job.status = 'failed';
      job.finishedAt = Date.now();
      job.noticePending = true;
      job.noticeShownAt = 0;
      appendActivity(`${job.key} [video] 两条视频渠道都失败，转连拍兜底`);
      // 连拍降级（2026-11-15，老大拍板）：上游视频队列不可控，排队失败后别让人空手——
      // 立刻改用连拍（2~4 张静图 + 本地合成），几秒出图、不依赖那条队列。
      // 只为「已经答应要画」的任务兜底一次，不递归重试；连拍也失败就照实说。
      try {
        const burst = await generateGifV2({ key: job.key, prompt: job.prompt, frames: 3, delayMs: 300, meter: 'fallback' });
        await deliverGeneratedImageV2(job.key, burst.imageId);
        job.status = 'fallback';
        job.imageId = burst.imageId;
        job.originalError = job.error;
        job.error = '';
        log(`[video-gen] ${job.key} 已降级连拍并发送 ${burst.imageId}（视频失败原因：${job.originalError.slice(0, 80)}）`);
        appendActivity(`${job.key} [video] 视频没排上，已自动降级连拍并发送：${burst.imageId}`);
      } catch (fallbackError) {
        log(`[video-gen] ${job.key} 连拍降级也失败：${fallbackError?.message ?? fallbackError}`);
        appendActivity(`${job.key} [video] 连拍降级也失败：${String(fallbackError?.message ?? fallbackError).slice(0, 100)}`);
      }
      // 2026-11-15：失败也必须立刻开口。旧逻辑只挂 noticePending 等「下一轮唤醒」，
      // 而下一轮可能二十分钟后（实测用户等了十分钟只等到沉默，还在问「画好了吗」）。
      // 这里主动排一次 wake，回执由 takeVideoJobNotices 注入，她才能当场说清没画成。
      try { scheduleWakeV2(job.key, 'videoJobDone'); } catch (wakeError) {
        log(`[video-gen] ${job.key} 失败回执唤醒安排异常：${wakeError?.message ?? wakeError}`);
      }
    } finally {
      pruneVideoJobs();
      saveVideoJobs();
    }
  }

  return runVideoGifJob;
}
