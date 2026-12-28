// 整函数搬出：recentBadCount（8 行，原 src/bridge.js L11313~L11320）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecentBadCount(deps) {
  const HEALTH_UPGRADE_BLOCK_MS = deps.HEALTH_UPGRADE_BLOCK_MS;

  function recentBadCount(snap, now = Date.now(), spanMs = HEALTH_UPGRADE_BLOCK_MS) {
    if (!snap || !Array.isArray(snap.events)) return 0;
    let n = 0;
    for (const e of snap.events) {
      if (e && e.kind !== 'ok' && now - Number(e.t || 0) < spanMs) n += 1;
    }
    return n;
  }

  return recentBadCount;
}
