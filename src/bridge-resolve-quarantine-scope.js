// 整函数搬出：resolveQuarantineScope（14 行，原 src/bridge.js L11009~L11022）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveQuarantineScope(deps) {
  const resolveQuotaScopePolicy = deps.resolveQuotaScopePolicy;
  const providerOf = deps.providerOf;
  const isRateOnly = deps.isRateOnly;
  const chainPolicy = deps.chainPolicy;
  const MODEL_SCOPED_QUOTA_RE = deps.MODEL_SCOPED_QUOTA_RE;

  function resolveQuarantineScope(tier, why, opts = {}) {
    const polished = chainPolicy();
    return resolveQuotaScopePolicy({
      tier,
      provider: providerOf(String(tier || '')),
      why,
      opts,
      policy: polished.quotaScopePolicy || {},
      protectedProviders: polished.protectedProviders,
      accountLevelProviders: polished.accountLevelProviders,
      isRateOnly,
      isModelScoped: (s) => MODEL_SCOPED_QUOTA_RE.test(String(s || '')),
    });
  }

  return resolveQuarantineScope;
}
