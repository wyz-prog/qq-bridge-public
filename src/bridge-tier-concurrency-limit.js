// 整函数搬出：tierConcurrencyLimit（12 行，原 src/bridge.js L11957~L11968）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTierConcurrencyLimit(deps) {
  const tierCapPenalty = deps.tierCapPenalty;
  const cfg = deps.cfg;
  const TIER_CONCURRENCY_DEFAULT = deps.TIER_CONCURRENCY_DEFAULT;

  function tierConcurrencyLimit(tier) {
    const pen = tierCapPenalty.get(tier);
    if (pen && Number(pen.until) > Date.now()) return Math.max(1, Number(pen.limit) || 1);
    if (pen) tierCapPenalty.delete(tier); // 过期即清，自动放开
    const tbl = cfg.dsh?.tierConcurrency;
    if (tbl && typeof tbl === 'object') {
      const raw = Number(tbl[tier] ?? tbl[String(tier).split('/').pop()]);
      if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
    }
    const d = Number(cfg.dsh?.tierConcurrencyDefault);
    return Number.isFinite(d) && d > 0 ? Math.floor(d) : TIER_CONCURRENCY_DEFAULT;
  }

  return tierConcurrencyLimit;
}
