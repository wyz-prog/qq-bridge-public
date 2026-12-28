// 整函数搬出：isTierQuotaExhausted（10 行，原 src/bridge.js L10704~L10713）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsTierQuotaExhausted(deps) {
  const isUpstreamBillingWall = deps.isUpstreamBillingWall;
  const TIER_TRANSPORT_RE = deps.TIER_TRANSPORT_RE;
  const TIER_QUOTA_RE = deps.TIER_QUOTA_RE;

  function isTierQuotaExhausted(msg) {
    const s = String(msg ?? '');
    if (TIER_TRANSPORT_RE.test(s)) return false;
    // 2026-12-02：上游「引导去充值」（403/401 + code 112 + pricingUrl）是额度耗尽，
    // 不是凭据失效。必须排在 TIER_HARD_RE 的 401/403 兜底之前，否则主链路会走
    // 「③ 硬故障 → quarantineProvider 整厂隔离」——2026-12-01 22:17 qoder 就是这样
    // 被封了整厂 3 天（群聊链第 2 档、私聊链第 4 档一起消失）。
    if (isUpstreamBillingWall(s)) return true;
    return TIER_QUOTA_RE.test(s);
  }

  return isTierQuotaExhausted;
}
