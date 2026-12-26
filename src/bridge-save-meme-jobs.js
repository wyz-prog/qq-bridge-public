// 整函数搬出：saveMemeJobs（13 行，原 src/bridge.js L4943~L4955）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveMemeJobs(deps) {
  const log = deps.log;
  const memeJobs = deps.memeJobs;
  const MEME_JOB_FILE = deps.MEME_JOB_FILE;
  const atomicWriteText = deps.atomicWriteText;

  function saveMemeJobs() {
    try {
      const obj = {};
      for (const [id, job] of memeJobs) {
        // options 里是完整入参（可能带参考图描述），落盘只留摘要，够复盘就行。
        const { options, ...rest } = job;
        obj[id] = { ...rest, prompt: String(job.prompt || '').slice(0, 200) };
      }
      atomicWriteText(MEME_JOB_FILE, JSON.stringify(obj));
    } catch (error) {
      log(`[meme] 任务索引写入失败：${error?.message ?? error}`);
    }
  }

  return saveMemeJobs;
}
