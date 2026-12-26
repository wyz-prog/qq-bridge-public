// 整函数搬出：releaseDailyPause（8 行，原 src/bridge.js L11234~L11241）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReleaseDailyPause(deps) {
  const log = deps.log;
  const saveModelPause = deps.saveModelPause;
  const getModelPausedUntil = deps.getModelPausedUntil;
  const setModelPausedUntil = deps.setModelPausedUntil;
  const setModelPauseReason = deps.setModelPauseReason;

  function releaseDailyPause(provider, why) {
    if (Date.now() >= getModelPausedUntil()) return false;
    setModelPausedUntil(0);
    setModelPauseReason('');
    saveModelPause();
    log(`[modelPause] ${provider} 探针通过（${why}），提前解除日配额熔断——不用等到明天零点`);
    return true;
  }

  return releaseDailyPause;
}
