// 整函数搬出：armPendingWakeDrainV2（14 行，原 src/bridge.js L14774~L14787）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createArmPendingWakeDrainV2(deps) {
  const oldestPendingWakeAtV2 = deps.oldestPendingWakeAtV2;
  const pendingWakeMaxWaitMs = deps.pendingWakeMaxWaitMs;
  const drainPendingWakeV2 = deps.drainPendingWakeV2;

  function armPendingWakeDrainV2(key, st) {
    if (!st || st.pendingWakeDrainTimer) return;
    const oldest = oldestPendingWakeAtV2(st);
    if (!oldest) return;
    const maxWait = pendingWakeMaxWaitMs();
    const waited = Date.now() - oldest;
    const delay = waited >= maxWait ? 1000 : Math.max(1000, maxWait - waited);
    const timer = setTimeout(() => {
      st.pendingWakeDrainTimer = null;
      drainPendingWakeV2(key);
    }, delay);
    timer.unref?.();
    st.pendingWakeDrainTimer = timer;
  }

  return armPendingWakeDrainV2;
}
