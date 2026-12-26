// 整函数搬出：forceBreakStuckTurn（19 行，原 src/bridge.js L6744~L6762）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createForceBreakStuckTurn(deps) {
  const log = deps.log;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const turnHardLimitNoted = deps.turnHardLimitNoted;
  const TURN_HARD_LIMIT_MS = deps.TURN_HARD_LIMIT_MS;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const api = deps.api;

  function forceBreakStuckTurn(key, sid, why) {
    if (sid) {
      const last = Number(turnHardLimitNoted.get(sid)) || 0;
      // 同一 session 一小时内只记一条日志，避免反复卡死时刷屏。
      if (!last || Date.now() - last > 60 * 60 * 1000) {
        turnHardLimitNoted.set(sid, Date.now());
        if (turnHardLimitNoted.size > 500) turnHardLimitNoted.clear();
        log(`[reserved2] ⚠️ ${why}，超过硬上限 ${Math.round(TURN_HARD_LIMIT_MS / 60000)} 分钟仍未结束 → 判定挂死，强制解除忙碌并停掉 DSH 侧工作 ${sid}`);
      }
    }
    dropPendingWakeKey(key);
    disarmPendingWakeLease(key);
    if (sid) {
      v2TurnStartAt.delete(sid);
      try {
        Promise.resolve(api.stopSessionWork(sid)).catch(() => {});
      } catch {}
    }
  }

  return forceBreakStuckTurn;
}
