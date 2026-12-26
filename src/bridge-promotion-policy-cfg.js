// 整函数搬出：promotionPolicyCfg（41 行，原 src/bridge.js L12301~L12341）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPromotionPolicyCfg(deps) {
  const PROMOTION_DEFAULTS = deps.PROMOTION_DEFAULTS;
  const cfg = deps.cfg;

  function promotionPolicyCfg() {
    const d = PROMOTION_DEFAULTS;
    const raw = cfg?.dsh?.promotionPolicy;
    if (!raw || typeof raw !== 'object') return { ...d, kinds: d.kinds.slice() };
    const num = (k) => {
      const n = Number(raw[k]);
      return Number.isFinite(n) && n > 0 ? n : d[k];
    };
    const kinds = (Array.isArray(raw.kinds) ? raw.kinds : d.kinds)
      .map(String).filter((k) => k === 'private' || k === 'group' || k === 'internal' || k === 'housekeeping');
    return {
      enabled: raw.enabled !== false,
      horizonDays: num('horizonDays'),
      reserveRatio: Math.min(0.9, Math.max(0, Number(raw.reserveRatio) >= 0 ? Number(raw.reserveRatio) : d.reserveRatio)),
      minSurplus: num('minSurplus'),
      dailyMinSurplus: num('dailyMinSurplus'),
      maxTiers: Math.max(1, Math.min(3, num('maxTiers'))),
      maxWindowDays: num('maxWindowDays'),
      refreshMs: Math.max(60_000, num('refreshMs')),
      // 聊天链促销档的地板窗口（0=不设）：低于它的档不许被顶到 private/group 链首。
      minWindowForChat: Math.max(0, Number(raw.minWindowForChat) >= 0 ? Number(raw.minWindowForChat) : d.minWindowForChat),
      // 点名不许被促销顶到链首的档（"provider/model" 或裸 "provider"，两种写法都认）。
      // 用途：某个池的积分还想烧，但它家的模型本身不能当主档（如思考复读）。
      // 只挡促销插档，不影响 privateChain/internalChain 里手工写死的档。
      // 2026-12-04 根修：支持结构化写法 { tier, until, sticky }——
      //   字符串 = 永久排除（兼容旧配置），但链薄时自动失效（见 promoExclusionDecision）；
      //   until  = 到点自动失效（果办/搭子临期池到期就不用再排除了）；
      //   sticky = 永不放行（思考复读这类品性退化档，链再薄也不许顶主档）。
      // 不再 .map(String)：那样会把对象拍成 "[object Object]"，动态条件全丢。
      excludeTiers: (Array.isArray(raw.excludeTiers) ? raw.excludeTiers : [])
        .map((x) => {
          if (x && typeof x === 'object' && !Array.isArray(x) && x.tier) {
            return { tier: String(x.tier), until: Number(x.until) || 0, sticky: x.sticky === true };
          }
          const s = String(x || '').trim();
          return s ? { tier: s, until: 0, sticky: false } : null;
        })
        .filter(Boolean),
      kinds: kinds.length ? kinds : d.kinds.slice(),
    };
  }

  return promotionPolicyCfg;
}
