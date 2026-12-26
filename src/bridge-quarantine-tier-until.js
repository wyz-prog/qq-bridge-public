// 整函数搬出：quarantineTierUntil（21 行，原 src/bridge.js L11869~L11889）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createQuarantineTierUntil(deps) {
  const providerOf = deps.providerOf;
  const modelTierQuarantine = deps.modelTierQuarantine;
  const isRateOnly = deps.isRateOnly;
  const quarantineProvider = deps.quarantineProvider;
  const coolDownTier = deps.coolDownTier;
  const resolveQuarantineScope = deps.resolveQuarantineScope;
  const isProtectedProvider = deps.isProtectedProvider;
  const quarantineTier = deps.quarantineTier;
  const saveModelChainState = deps.saveModelChainState;

  function quarantineTierUntil(tier, until, why) {
    if (!tier || !Number.isFinite(until)) return;
    // 受保护 provider（hfapi）不按天隔离：额度能买，隔离它等于自断链尾那条路。
    // 改成短冷却 + 告警，恢复后由探针自动放行。
    if (isProtectedProvider(providerOf(tier))) {
      quarantineTier(tier, why);
      return;
    }
    const prev = Number(modelTierQuarantine.get(tier) || 0);
    if (prev >= until) return; // 已有的隔离更长，不要缩短
    // RATE_ONLY（2026-11-11 19:00）：纯限流不该按天封 —— 退回分钟级冷却。
    if (isRateOnly(why)) {
      coolDownTier(tier, why);
      return;
    }
    modelTierQuarantine.set(tier, until);
    // 同 quarantineTier：统一走策略表（2026-12-01），这里不再重复写正则。
    const verdict = resolveQuarantineScope(tier, why);
    if (verdict.promote) quarantineProvider(verdict.provider, until, why);
    saveModelChainState();
  }

  return quarantineTierUntil;
}
