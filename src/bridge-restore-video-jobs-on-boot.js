// 整函数搬出：restoreVideoJobsOnBoot（35 行，原 src/bridge.js L5271~L5305）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRestoreVideoJobsOnBoot(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const pruneVideoJobs = deps.pruneVideoJobs;
  const saveVideoJobs = deps.saveVideoJobs;
  const VIDEO_JOB_FILE = deps.VIDEO_JOB_FILE;
  const videoJobs = deps.videoJobs;
  const appendActivity = deps.appendActivity;

  function restoreVideoJobsOnBoot() {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(VIDEO_JOB_FILE, 'utf8'));
    } catch {
      return; // 首次没有文件，正常
    }
    let interrupted = 0;
    for (const [id, job] of Object.entries(parsed || {})) {
      if (!id || !job || !job.key) continue;
      const wasRunning = job.status === 'running';
      if (wasRunning) interrupted += 1;
      videoJobs.set(id, {
        jobId: id,
        key: String(job.key),
        prompt: String(job.prompt || ''),
        status: wasRunning ? 'failed' : String(job.status || 'failed'),
        imageId: job.imageId || null,
        seconds: job.seconds || null,
        error: wasRunning ? '桥接重启导致任务中断（排队或生成未完成）' : (job.error || null),
        createdAt: Number(job.createdAt) || 0,
        finishedAt: wasRunning ? Date.now() : (Number(job.finishedAt) || 0),
        noticePending: wasRunning ? true : job.noticePending === true,
        noticeShownAt: wasRunning ? 0 : (Number(job.noticeShownAt) || 0)
      });
    }
    const prunedOld = pruneVideoJobs();
    if (interrupted || prunedOld) {
      if (interrupted) {
        log(`[video-gen] 启动恢复：${interrupted} 条上次未完成的视频任务已标记为失败（桥接重启中断）`);
        appendActivity(`[video] 启动恢复：${interrupted} 条视频任务因重启中断，已标记失败`);
      }
      saveVideoJobs(); // 把 failed / 淘汰结果落盘，避免下次启动重复处理
    }
  }

  return restoreVideoJobsOnBoot;
}
