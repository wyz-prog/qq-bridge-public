// 整函数搬出：refreshAllDefaultWakeConfigsV2（8 行，原 src/bridge.js L12502~L12509）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRefreshAllDefaultWakeConfigsV2(deps) {
  const refreshDefaultWakeConfigV2 = deps.refreshDefaultWakeConfigV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const socialV2 = deps.socialV2;

  function refreshAllDefaultWakeConfigsV2() {
    let changed = false;
    for (const st of socialV2.conversations.values()) {
      if (refreshDefaultWakeConfigV2(st)) changed = true;
    }
    if (changed) saveSocialV2State();
    return changed;
  }

  return refreshAllDefaultWakeConfigsV2;
}
