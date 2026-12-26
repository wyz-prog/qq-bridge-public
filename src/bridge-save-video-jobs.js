// 整函数搬出：saveVideoJobs（11 行，原 src/bridge.js L4848~L4858）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveVideoJobs(deps) {
  const log = deps.log;
  const videoJobs = deps.videoJobs;
  const VIDEO_JOB_FILE = deps.VIDEO_JOB_FILE;
  const atomicWriteText = deps.atomicWriteText;

  function saveVideoJobs() {
    try {
      const obj = {};
      for (const [id, job] of videoJobs) {
        obj[id] = { ...job, prompt: String(job.prompt || '').slice(0, 200) };
      }
      atomicWriteText(VIDEO_JOB_FILE, JSON.stringify(obj));
    } catch (error) {
      log(`[video-gen] 任务索引写入失败：${error?.message ?? error}`);
    }
  }

  return saveVideoJobs;
}
