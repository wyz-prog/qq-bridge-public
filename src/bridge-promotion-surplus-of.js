// 整函数搬出：promotionSurplusOf（29 行，原 src/bridge.js L11481~L11509）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPromotionSurplusOf(deps) {
  const parseExpireAt = deps.parseExpireAt;
  const PROMOTION_DEFAULTS = deps.PROMOTION_DEFAULTS;

  function promotionSurplusOf(pool, now = Date.now(), pol = PROMOTION_DEFAULTS, live = null, observedBurn = 0) {
    const balance = live && Number.isFinite(live.balance) ? live.balance : Number(pool?.balance);
    if (!Number.isFinite(balance) || balance <= 0) {
      return { surplus: 0, until: 0, batchBalance: 0, burn: 0, daysLeft: 0, balance: 0 };
    }
    const burn = Number(pool?.dailyBurn) > 0 ? Number(pool.dailyBurn) : Math.max(0, Number(observedBurn) || 0);
    const rawBatches = Array.isArray(pool?.batches) && pool.batches.length
      ? pool.batches.map((b) => ({ amount: Number(b?.amount), expiresAt: parseExpireAt(b?.expiresAt) }))
      : [{ amount: balance, expiresAt: parseExpireAt(live?.expireAt) || parseExpireAt(pool?.expiresAt) }];
    let surplus = 0;
    let batchBalance = 0;
    let until = 0;
    let daysLeft = 0;
    for (const b of rawBatches) {
      if (!Number.isFinite(b.amount) || b.amount <= 0 || !b.expiresAt) continue;
      const dl = (b.expiresAt - now) / 86400_000;
      if (dl <= 0 || dl > pol.horizonDays) continue;
      const left = b.amount - burn * dl - b.amount * pol.reserveRatio;
      if (left <= 0) continue;
      surplus += left;
      batchBalance += b.amount;
      if (!until || b.expiresAt < until) until = b.expiresAt;
      daysLeft = Math.max(daysLeft, dl);
    }
    return {
      surplus: Math.round(surplus), until, batchBalance: Math.round(batchBalance),
      burn: Math.round(burn), daysLeft: Math.round(daysLeft * 10) / 10, balance,
    };
  }

  return promotionSurplusOf;
}
