// 整函数搬出：restoreMemeJobsOnBoot（33 行，原 src/bridge.js L5307~L5339）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRestoreMemeJobsOnBoot(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const pruneMemeJobs = deps.pruneMemeJobs;
  const saveMemeJobs = deps.saveMemeJobs;
  const MEME_JOB_FILE = deps.MEME_JOB_FILE;
  const memeJobs = deps.memeJobs;

  function restoreMemeJobsOnBoot() {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(MEME_JOB_FILE, 'utf8'));
    } catch {
      return; // 首次没有文件，正常
    }
    let interrupted = 0;
    for (const [id, job] of Object.entries(parsed || {})) {
      if (!id || !job || !job.key) continue;
      const wasRunning = job.status === 'running';
      if (wasRunning) interrupted += 1;
      memeJobs.set(id, {
        jobId: id,
        key: String(job.key),
        prompt: String(job.prompt || ''),
        status: wasRunning ? 'failed' : String(job.status || 'failed'),
        memeId: job.memeId || null,
        label: String(job.label || ''),
        sent: job.sent === true,
        error: wasRunning ? '桥接重启导致造表情中断（画图未完成）' : (job.error || null),
        sendError: job.sendError || null,
        createdAt: Number(job.createdAt) || 0,
        finishedAt: wasRunning ? Date.now() : (Number(job.finishedAt) || 0),
        noticePending: wasRunning ? true : job.noticePending === true,
        noticeShownAt: wasRunning ? 0 : (Number(job.noticeShownAt) || 0)
      });
    }
    if (pruneMemeJobs() || interrupted) {
      if (interrupted) log(`[meme] 启动恢复：${interrupted} 条上次没造完的表情任务已标记为失败（桥接重启中断）`);
      saveMemeJobs();
    }
  }

  return restoreMemeJobsOnBoot;
}
