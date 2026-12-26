// 整函数搬出：quotaAtLimit（8 行，原 src/bridge.js L11440~L11447）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createQuotaAtLimit(deps) {
  const SMART_REGULATE_DEFAULTS = deps.SMART_REGULATE_DEFAULTS;
  const smartRegulateCfg = deps.smartRegulateCfg;
  const quotaRatioOf = deps.quotaRatioOf;

  function quotaAtLimit(provider) {
    let sc = SMART_REGULATE_DEFAULTS;
    try { if (typeof smartRegulateCfg === 'function') sc = smartRegulateCfg(); } catch { /* 用默认值 */ }
    if (!sc || sc.enabled === false || sc.mode === 'off') return false;
    const r = quotaRatioOf(provider);
    if (!Number.isFinite(r)) return false;
    return r >= (Number(sc.quotaGuardRatio) || 0.9);
  }

  return quotaAtLimit;
}
