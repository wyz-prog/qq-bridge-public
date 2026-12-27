// 整函数搬出：pauseModelUntilTomorrow（9 行，原 src/bridge.js L10593~L10601）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPauseModelUntilTomorrow(deps) {
  const log = deps.log;
  const saveModelPause = deps.saveModelPause;
  const setModelPausedUntil = deps.setModelPausedUntil;
  const setModelPauseReason = deps.setModelPauseReason;

  function pauseModelUntilTomorrow(why) {
    const next = new Date();
    next.setDate(next.getDate() + 1);
    next.setHours(0, 5, 0, 0); // 零点后留 5 分钟给对端重置
    setModelPausedUntil(next.getTime());
    setModelPauseReason(why);
    saveModelPause();
    log(`[modelPause] 模型侧日配额耗尽，熔断到 ${next.toLocaleString('zh-CN')}（期间不再唤醒，避免空转刷请求）`);
  }

  return pauseModelUntilTomorrow;
}
