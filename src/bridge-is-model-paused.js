// 整函数搬出：isModelPaused（10 行，原 src/bridge.js L10610~L10619）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsModelPaused(deps) {
  const log = deps.log;
  const saveModelPause = deps.saveModelPause;
  const getModelPausedUntil = deps.getModelPausedUntil;
  const setModelPausedUntil = deps.setModelPausedUntil;
  const getModelPauseReason = deps.getModelPauseReason;
  const setModelPauseReason = deps.setModelPauseReason;

  function isModelPaused() {
    if (Date.now() < getModelPausedUntil()) return true;
    if (getModelPausedUntil()) {
      log(`[modelPause] 熔断到期（原因为「${getModelPauseReason()}」），恢复正常唤醒`);
      setModelPausedUntil(0);
      setModelPauseReason('');
      saveModelPause();
    }
    return false;
  }

  return isModelPaused;
}
