// 整函数搬出：providerConcurrencyLimit（11 行，原 src/bridge.js L11907~L11917）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProviderConcurrencyLimit(deps) {
  const providerCapPenalty = deps.providerCapPenalty;
  const cfg = deps.cfg;

  function providerConcurrencyLimit(provider) {
    const pen = providerCapPenalty.get(provider);
    if (pen && Number(pen.until) > Date.now()) return Math.max(1, Number(pen.limit) || 1);
    if (pen) providerCapPenalty.delete(provider);
    const tbl = cfg.dsh?.providerConcurrency;
    if (tbl && typeof tbl === 'object') {
      const raw = Number(tbl[provider]);
      if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
    }
    return 0;
  }

  return providerConcurrencyLimit;
}
