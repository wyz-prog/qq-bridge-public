// 整函数搬出：computePromotionCandidates（38 行，原 src/bridge.js L12409~L12446）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createComputePromotionCandidates(deps) {
  const parseExpireAt = deps.parseExpireAt;
  const noteBalanceSample = deps.noteBalanceSample;
  const observedBurnPerDay = deps.observedBurnPerDay;
  const liveCreditOf = deps.liveCreditOf;
  const providerFullyUncallable = deps.providerFullyUncallable;
  const promotionSurplusOf = deps.promotionSurplusOf;
  const PROMOTION_DEFAULTS = deps.PROMOTION_DEFAULTS;
  const quotaMonitorState = deps.quotaMonitorState;

  function computePromotionCandidates(ledger, now = Date.now(), pol = PROMOTION_DEFAULTS) {
    const pools = { ...(ledger?.pools && typeof ledger.pools === 'object' ? ledger.pools : {}) };
    // 2026-11-19 老大「任何一个花积分的地方」：台账没登记、但探针有实时余额+到期日的池也算候选。
    // 以前只认 state/model-pools.json，qoder 753 分这种「只在杂活链、没人补台账」的池永远等不到促销。
    const seenProviders = new Set(Object.keys(pools));
    for (const tier of Object.keys(quotaMonitorState?.tiers || {})) {
      const provider = String(tier).split('/')[0];
      if (!provider || seenProviders.has(provider)) continue;
      seenProviders.add(provider);
      const live = liveCreditOf(provider);
      if (!live || !Number.isFinite(live.balance) || live.balance <= 0) continue;
      const expiresAt = parseExpireAt(live.expireAt);
      if (!expiresAt) continue;
      pools[provider] = {
        balance: live.balance,
        unit: '积分',
        expiresAt: live.expireAt,
        ...(Array.isArray(live.batches) && live.batches.length ? { batches: live.batches } : {}),
        _live: true,
      };
    }
    const out = [];
    for (const [provider, pool] of Object.entries(pools)) {
      if (!pool || typeof pool !== 'object') continue;
      if (String(pool.unit || '').includes('每日免费')) continue; // 每日免费额无需促销
      if (providerFullyUncallable(provider)) continue; // 配了也跑不起来：余额再临期也不算候选
      const live = liveCreditOf(provider);
      if (live) noteBalanceSample(provider, live.balance);
      const r = promotionSurplusOf(pool, now, pol, live, observedBurnPerDay(provider));
      // 2026-11-17：24 小时内到期的（果办每日签到 100 分当天清零）不该按 120 分门槛筛掉，
      // 否则「当天不用就作废」的积分永远等不到促销。日额度门槛默认 10 分。
      const daily = r.until && (r.until - now) <= 1.5 * 86400_000;
      const need = daily ? (Number(pol.dailyMinSurplus) > 0 ? Number(pol.dailyMinSurplus) : 10) : pol.minSurplus;
      if (!r.until || r.surplus < need) continue;
      out.push({ provider, ...r });
    }
    return out.sort((a, b) => b.surplus - a.surplus);
  }

  return computePromotionCandidates;
}
