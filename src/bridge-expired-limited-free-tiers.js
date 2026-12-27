// 整函数搬出：expiredLimitedFreeTiers（8 行，原 src/bridge.js L11639~L11646）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createExpiredLimitedFreeTiers(deps) {
  const logThrottled = deps.logThrottled;
  const chainPolicy = deps.chainPolicy;

  function expiredLimitedFreeTiers() {
    const p = chainPolicy();
    if (!p.limitedFreeTiers.length || !p.limitedFreeExpiresAt || Date.now() < p.limitedFreeExpiresAt) return null;
    const expired = new Set(p.limitedFreeTiers);
    logThrottled('limited-free-expired', 6 * 3600_000,
      `[modelChain] 限免档已于 ${new Date(p.limitedFreeExpiresAt).toISOString().slice(0, 10)} 到期，自动撤掉 ${expired.size} 档；请到控制台确认是否已转付费`);
    return expired;
  }

  return expiredLimitedFreeTiers;
}
