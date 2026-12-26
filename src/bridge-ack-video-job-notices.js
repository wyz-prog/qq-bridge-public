// 整函数搬出：ackVideoJobNotices（10 行，原 src/bridge.js L4901~L4910）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAckVideoJobNotices(deps) {
  const saveVideoJobs = deps.saveVideoJobs;
  const videoJobs = deps.videoJobs;

  function ackVideoJobNotices(key) {
    let dirty = false;
    for (const job of videoJobs.values()) {
      if (job.key !== key || !job.noticePending) continue;
      if (!(Number(job.noticeShownAt) > 0)) continue;
      job.noticePending = false;
      dirty = true;
    }
    if (dirty) saveVideoJobs();
  }

  return ackVideoJobNotices;
}
