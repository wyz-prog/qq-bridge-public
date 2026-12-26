// 整函数搬出：forgetConversationCaches（10 行，原 src/bridge.js L6793~L6802）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createForgetConversationCaches(deps) {
  const lastSendFailed = deps.lastSendFailed;
  const activeWaits = deps.activeWaits;
  const queuedHintAt = deps.queuedHintAt;
  const slangSubmitTimes = deps.slangSubmitTimes;
  const feedbackTimes = deps.feedbackTimes;
  const wakeConfigMissCount = deps.wakeConfigMissCount;
  const wakeConfigUpdatedKeys = deps.wakeConfigUpdatedKeys;
  const markReadCalledKeys = deps.markReadCalledKeys;

  function forgetConversationCaches(key) {
    lastSendFailed.delete(key);
    activeWaits.delete(key);
    queuedHintAt.delete(key);
    slangSubmitTimes.delete(key);
    feedbackTimes.delete(key);
    wakeConfigMissCount.delete(key);
    wakeConfigUpdatedKeys.delete(key);
    markReadCalledKeys.delete(key);
  }

  return forgetConversationCaches;
}
