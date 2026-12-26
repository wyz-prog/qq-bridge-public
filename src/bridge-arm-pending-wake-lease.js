// 整函数搬出：armPendingWakeLease（10 行，原 src/bridge.js L6480~L6489）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createArmPendingWakeLease(deps) {
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const pendingWakeLeaseTimers = deps.pendingWakeLeaseTimers;
  const TURN_BUSY_LEASE_MS = deps.TURN_BUSY_LEASE_MS;

  function armPendingWakeLease(key) {
    const old = pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      dropPendingWakeKey(key);
      pendingWakeLeaseTimers.delete(key);
    }, TURN_BUSY_LEASE_MS);
    timer.unref?.();
    pendingWakeLeaseTimers.set(key, timer);
  }

  return armPendingWakeLease;
}
