// 整函数搬出：scheduleSessionRotateBeforeCompaction（13 行，原 src/bridge.js L12327~L12339）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleSessionRotateBeforeCompaction(deps) {
  const log = deps.log;
  const dropStickySession = deps.dropStickySession;
  const retireSession = deps.retireSession;
  const state = deps.state;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;

  function scheduleSessionRotateBeforeCompaction(key, sessionId, why) {
    setTimeout(() => {
      try {
        if (state.sessions[key] !== sessionId) return; // 期间已经换过/重置过
        log(why);
        dropStickySession(key);
        retireSession(key);
        setModelSelectionEpoch(getModelSelectionEpoch() + (1));
      } catch (error) {
        log(`[压缩规避] 换会话失败（忽略，退回让 DSH 压缩）：${error?.message ?? error}`);
      }
    }, 0);
  }

  return scheduleSessionRotateBeforeCompaction;
}
