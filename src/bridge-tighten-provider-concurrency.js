// 整函数搬出：tightenProviderConcurrency（13 行，原 src/bridge.js L12099~L12111）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTightenProviderConcurrency(deps) {
  const providerCapPenalty = deps.providerCapPenalty;
  const logThrottled = deps.logThrottled;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const tightenedConcurrencyLimit = deps.tightenedConcurrencyLimit;
  const TIER_CONCURRENCY_PENALTY_MS = deps.TIER_CONCURRENCY_PENALTY_MS;

  function tightenProviderConcurrency(provider, why) {
    if (!provider) return false;
    const configured = providerConcurrencyLimit(provider);
    if (!configured) return false; // 没配过上限就别凭空发明一个
    // 惩罚期内只罚一次：否则每次基于「惩罚后的值」再收 1/4，会递推成 30→8→2→1。
    const pen = providerCapPenalty.get(provider);
    if (pen && Number(pen.until) > Date.now()) return false;
    const target = tightenedConcurrencyLimit(configured);
    providerCapPenalty.set(provider, { limit: target, until: Date.now() + TIER_CONCURRENCY_PENALTY_MS });
    logThrottled(`conc-prov:${provider}`, 5 * 60_000,
      `[concurrency] ${provider} 撞账户级限流，provider 并发上限 ${configured} → ${target}（收紧到 1/4，不再一刀切到 1；${Math.round(TIER_CONCURRENCY_PENALTY_MS / 60000)} 分钟后放开）（${String(why || '').slice(0, 60)}）`);
    return true;
  }

  return tightenProviderConcurrency;
}
