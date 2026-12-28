// 整函数搬出：tightenTierConcurrency（12 行，原 src/bridge.js L12001~L12012）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTightenTierConcurrency(deps) {
  const tierCapPenalty = deps.tierCapPenalty;
  const logThrottled = deps.logThrottled;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const tightenedConcurrencyLimit = deps.tightenedConcurrencyLimit;
  const TIER_CONCURRENCY_PENALTY_MS = deps.TIER_CONCURRENCY_PENALTY_MS;

  function tightenTierConcurrency(tier, why) {
    if (!tier) return false;
    // 同上：惩罚期内不重复罚，避免按 1/4 递推到 1。
    const pen = tierCapPenalty.get(tier);
    if (pen && Number(pen.until) > Date.now()) return false;
    const cur = tierConcurrencyLimit(tier);
    const target = tightenedConcurrencyLimit(cur);
    tierCapPenalty.set(tier, { limit: target, until: Date.now() + TIER_CONCURRENCY_PENALTY_MS });
    logThrottled(`conc-tighten:${tier}`, 5 * 60_000,
      `[concurrency] ${tier} 撞限流，并发上限 ${cur} → ${target}（收紧到 1/4，不再一刀切到 1；${Math.round(TIER_CONCURRENCY_PENALTY_MS / 60000)} 分钟后放开）（${String(why || '').slice(0, 60)}）`);
    return true;
  }

  return tightenTierConcurrency;
}
