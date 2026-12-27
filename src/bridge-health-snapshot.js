// 整函数搬出：healthSnapshot（32 行，原 src/bridge.js L13162~L13193）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHealthSnapshot(deps) {
  const tierHealth = deps.tierHealth;
  const tierHealthScore = deps.tierHealthScore;
  const modelTierQuarantine = deps.modelTierQuarantine;
  const modelTierCooldown = deps.modelTierCooldown;
  const smartRegulateCfg = deps.smartRegulateCfg;
  const isTierBlocked = deps.isTierBlocked;
  const resolveModelChain = deps.resolveModelChain;
  const quotaRatioOf = deps.quotaRatioOf;
  const effectivePromotion = deps.effectivePromotion;
  const autoPromotionPlan = deps.autoPromotionPlan;

  function healthSnapshot() {
    const now = Date.now();
    const sc = smartRegulateCfg();
    const tiers = [...tierHealth.entries()].map(([tier, s]) => ({
      tier,
      score: tierHealthScore({ ...s, blockedUntil: Math.max(Number(modelTierQuarantine.get(tier) || 0), Number(modelTierCooldown.get(tier) || 0)) }, now, { windowMs: sc.windowMs }),
      streakOk: s.streakOk, streakBad: s.streakBad,
      lastOkAt: s.lastOkAt, lastAt: s.lastAt,
      samples: (s.events || []).length, blocked: isTierBlocked(tier),
    })).sort((a, b) => a.tier.localeCompare(b.tier));
    // 免费额度利用率（只读）：让「额度还闲着」这件事在巡检里看得见，
    // 否则又会出现「一边报错没模型可用、一边额度没吃完」而没人发现（2026-11-07）。
    const quota = {};
    try {
      for (const p of new Set(resolveModelChain('').map((t) => String(t.provider)))) {
        const r = quotaRatioOf(p);
        if (Number.isFinite(r)) quota[p] = Math.round(r * 100) / 100;
      }
    } catch { /* 读不到额度就当未知 */ }
    // 促销方案（2026-11-16）：控制台/巡检要能直接看到「现在是谁在顶链首、销到什么时候」。
    const promotion = {
      auto: autoPromotionPlan ? {
        at: autoPromotionPlan.at, until: autoPromotionPlan.until,
        tiers: autoPromotionPlan.tiers, pools: autoPromotionPlan.pools || [],
      } : null,
      active: {
        private: effectivePromotion('private'),
        group: effectivePromotion('group'),
      },
    };
    return { ok: true, at: now, enabled: sc.enabled, mode: sc.mode, windowMs: sc.windowMs, tiers, quota, promotion };
  }

  return healthSnapshot;
}
