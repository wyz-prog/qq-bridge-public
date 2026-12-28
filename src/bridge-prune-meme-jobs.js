// 整函数搬出：pruneMemeJobs（18 行，原 src/bridge.js L4976~L4993）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPruneMemeJobs(deps) {
  const memeJobs = deps.memeJobs;
  const MEME_JOB_TTL_MS = deps.MEME_JOB_TTL_MS;
  const MEME_JOB_KEEP = deps.MEME_JOB_KEEP;

  function pruneMemeJobs() {
    const nowP = Date.now();
    let pruned = false;
    for (const [id, job] of memeJobs) {
      if (job.noticePending || job.status === 'running') continue;
      const ts = Number(job.finishedAt) || Number(job.createdAt) || 0;
      if (ts && nowP - ts > MEME_JOB_TTL_MS) { memeJobs.delete(id); pruned = true; }
    }
    if (memeJobs.size > MEME_JOB_KEEP) {
      for (const [id, job] of memeJobs) {
        if (memeJobs.size <= MEME_JOB_KEEP) break;
        if (job.status === 'running' || job.noticePending) continue;
        memeJobs.delete(id);
        pruned = true;
      }
    }
    return pruned;
  }

  return pruneMemeJobs;
}
