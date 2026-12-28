// 整函数搬出：tightenChainRate（9 行，原 src/bridge.js L11816~L11824）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTightenChainRate(deps) {
  const providerOf = deps.providerOf;
  const logThrottled = deps.logThrottled;
  const chainRate = deps.chainRate;
  const cfg = deps.cfg;

  function tightenChainRate(tier, why) {
    if (!tier) return;
    const prov = providerOf(tier);
    try {
      const changed = chainRate.tighten({ tier, provider: prov, cfg: cfg });
      if (changed) logThrottled(`rate-tighten:${tier}`, 5 * 60_000,
        `[rate] ${tier} 撞限流，频率收紧到 1/4（30 分钟后放开）（${String(why || '').slice(0, 60)}）`);
    } catch { /* 收紧失败不影响换档 */ }
  }

  return tightenChainRate;
}
