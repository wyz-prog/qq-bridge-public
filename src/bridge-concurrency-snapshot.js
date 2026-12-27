// 整函数搬出：concurrencySnapshot（38 行，原 src/bridge.js L14551~L14588）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createConcurrencySnapshot(deps) {
  const tierCapPenalty = deps.tierCapPenalty;
  const providerCapPenalty = deps.providerCapPenalty;
  const tierLoadSnapshot = deps.tierLoadSnapshot;
  const resolveModelChain = deps.resolveModelChain;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const providerLoadSnapshot = deps.providerLoadSnapshot;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const TIER_CONCURRENCY_ACTIVE_MS = deps.TIER_CONCURRENCY_ACTIVE_MS;

  function concurrencySnapshot() {
    const load = tierLoadSnapshot();
    const now = Date.now();
    const tiers = [...new Set([
      ...resolveModelChain('').map((t) => `${t.provider}/${t.model}`),
      ...load.keys(),
      ...tierCapPenalty.keys(),
    ])].sort().map((tier) => {
      const pen = tierCapPenalty.get(tier);
      return {
        tier,
        limit: tierConcurrencyLimit(tier),
        inUse: load.get(tier) || 0,
        saturated: (load.get(tier) || 0) >= tierConcurrencyLimit(tier),
        penaltyUntil: pen && Number(pen.until) > now ? Number(pen.until) : 0,
      };
    });
    // 账户维度：同 provider 的档共用一条并发通道，单看档位会误判「还有空位」。
    const provLoad = providerLoadSnapshot(load);
    const provSet = new Set([
      ...resolveModelChain('').map((t) => String(t.provider)),
      ...provLoad.keys(),
      ...providerCapPenalty.keys(),
    ]);
    const provRows = [...provSet].sort().map((provider) => {
      const cap = providerConcurrencyLimit(provider);
      const pen = providerCapPenalty.get(provider);
      const inUse = provLoad.get(provider) || 0;
      return {
        provider,
        limit: cap,                         // 0 = 未设上限
        inUse,
        saturated: !!cap && inUse >= cap,
        penaltyUntil: pen && Number(pen.until) > now ? Number(pen.until) : 0,
      };
    });
    return { ok: true, at: now, activeMs: TIER_CONCURRENCY_ACTIVE_MS, defaultLimit: tierConcurrencyLimit('__default__'), tiers, providers: provRows };
  }

  return concurrencySnapshot;
}
