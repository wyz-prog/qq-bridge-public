// 整函数搬出：autoViewedDesc（13 行，原 src/bridge.js L5391~L5403）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAutoViewedDesc(deps) {
  const log = deps.log;
  const describeImageViaWorker = deps.describeImageViaWorker;
  const describeImageViaAgnes = deps.describeImageViaAgnes;

  async function autoViewedDesc({ dataBase64, mimeType, label }) {
    try {
      return await describeImageViaWorker({ dataBase64, mimeType, label });
    } catch (workerErr) {
      log(`[viewmem] 识图 ${label} 辅助模型worker失败 → 回落 Agnes：${String(workerErr?.message ?? workerErr).slice(0, 120)}`);
      try {
        return await describeImageViaAgnes({ dataBase64, mimeType, label });
      } catch (agnesErr) {
        log(`[viewmem] 识图 ${label} Agnes 也失败 → 放弃落盘：${String(agnesErr?.message ?? agnesErr).slice(0, 120)}`);
        throw workerErr; // 两路都挂，交给 lib 吞掉计入 failed，不影响消息流
      }
    }
  }

  return autoViewedDesc;
}
