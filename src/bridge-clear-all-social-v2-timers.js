// 整函数搬出：clearAllSocialV2Timers（9 行，原 src/bridge.js L14554~L14562）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createClearAllSocialV2Timers(deps) {
  const messageMediaStore = deps.messageMediaStore;
  const clearSocialV2Timers = deps.clearSocialV2Timers;
  const socialV2 = deps.socialV2;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const pendingWakeSince = deps.pendingWakeSince;
  const wakeConfigUpdatedKeys = deps.wakeConfigUpdatedKeys;
  const markReadCalledKeys = deps.markReadCalledKeys;
  const wakeConfigMissCount = deps.wakeConfigMissCount;

  function clearAllSocialV2Timers() {
    for (const key of socialV2.conversations.keys()) clearSocialV2Timers(key);
    pendingWakeKeys.clear();
    pendingWakeSince.clear();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    messageMediaStore.clear();
  }

  return clearAllSocialV2Timers;
}
