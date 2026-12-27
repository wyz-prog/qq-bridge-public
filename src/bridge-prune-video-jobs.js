// 整函数搬出：pruneVideoJobs（18 行，原 src/bridge.js L4900~L4917）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPruneVideoJobs(deps) {
  const videoJobs = deps.videoJobs;
  const VIDEO_JOB_TTL_MS = deps.VIDEO_JOB_TTL_MS;
  const VIDEO_JOB_KEEP = deps.VIDEO_JOB_KEEP;

  function pruneVideoJobs() {
    const nowP = Date.now();
    let pruned = false;
    for (const [id, job] of videoJobs) {
      if (job.noticePending || job.status === 'running') continue;
      const ts = Number(job.finishedAt) || Number(job.createdAt) || 0;
      if (ts && nowP - ts > VIDEO_JOB_TTL_MS) { videoJobs.delete(id); pruned = true; }
    }
    if (videoJobs.size > VIDEO_JOB_KEEP) {
      for (const [id, job] of videoJobs) {
        if (videoJobs.size <= VIDEO_JOB_KEEP) break;
        if (job.status === 'running' || job.noticePending) continue;
        videoJobs.delete(id);
        pruned = true;
      }
    }
    return pruned;
  }

  return pruneVideoJobs;
}
