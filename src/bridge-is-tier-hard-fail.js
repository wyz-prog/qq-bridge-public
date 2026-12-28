// 整函数搬出：isTierHardFail（12 行，原 src/bridge.js L10803~L10814）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsTierHardFail(deps) {
  const isUpstreamBillingWall = deps.isUpstreamBillingWall;
  const TIER_TRANSPORT_RE = deps.TIER_TRANSPORT_RE;
  const TIER_QUOTA_RE = deps.TIER_QUOTA_RE;
  const TIER_CONTENT_REFUSAL_RE = deps.TIER_CONTENT_REFUSAL_RE;
  const TIER_HARD_RE = deps.TIER_HARD_RE;

  function isTierHardFail(msg) {
    const s = String(msg ?? '');
    if (TIER_TRANSPORT_RE.test(s)) return false;
    if (TIER_QUOTA_RE.test(s)) return false;
    // 2026-12-02：上游「引导去充值」带 403，TIER_HARD_RE 的 \b(401|403)\b 会把它抓成
    // 「键失效」→ 整厂隔离。它是额度耗尽，不是凭据失效 —— 必须在这里就排除掉。
    if (isUpstreamBillingWall(s)) return false;
    // 内容拒答不是硬故障（见 TIER_CONTENT_REFUSAL_RE 处注释）：它是 403，但这家没坏。
    // 放行到专门的分支去「只降档、不罚档」，否则一个被拒的提问能封掉一整个 provider 一天。
    if (TIER_CONTENT_REFUSAL_RE.test(s)) return false;
    return TIER_HARD_RE.test(s);
  }

  return isTierHardFail;
}
