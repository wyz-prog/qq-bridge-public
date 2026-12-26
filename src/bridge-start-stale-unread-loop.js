// 整函数搬出：startStaleUnreadLoop（8 行，原 src/bridge.js L13520~L13527）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartStaleUnreadLoop(deps) {
  const log = deps.log;
  const staleUnreadTick = deps.staleUnreadTick;
  const getStaleUnreadTimer = deps.getStaleUnreadTimer;
  const setStaleUnreadTimer = deps.setStaleUnreadTimer;
  const STALE_UNREAD_TICK_MS = deps.STALE_UNREAD_TICK_MS;
  const STALE_UNREAD_QUIET_MS = deps.STALE_UNREAD_QUIET_MS;
  const STALE_UNREAD_COOLDOWN_MS = deps.STALE_UNREAD_COOLDOWN_MS;

  function startStaleUnreadLoop() {
    if (getStaleUnreadTimer()) return;
    setStaleUnreadTimer(setInterval(staleUnreadTick, STALE_UNREAD_TICK_MS));
    getStaleUnreadTimer().unref?.();
    const first = setTimeout(staleUnreadTick, 45_000);
    first.unref?.();
    log(`未读积压兜底已挂载：每 ${Math.round(STALE_UNREAD_TICK_MS / 1000)}s 巡检（静置 ${Math.round(STALE_UNREAD_QUIET_MS / 60000)} 分钟、同一会话 ${Math.round(STALE_UNREAD_COOLDOWN_MS / 60000)} 分钟最多补一次）`);
  }

  return startStaleUnreadLoop;
}
