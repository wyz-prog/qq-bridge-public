// 整函数搬出：visionTierFitsContext（9 行，原 src/bridge.js L5266~L5274）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createVisionTierFitsContext(deps) {
  const currentContextTokens = deps.currentContextTokens;
  const chainPolicy = deps.chainPolicy;
  const modelWindowOf = deps.modelWindowOf;

  function visionTierFitsContext(provider, model, key) {
    let ctx = 0;
    try { ctx = currentContextTokens(key) || 0; } catch { ctx = 0; }
    if (!ctx) return true; // 新会话/账本还没记：当"都装得下"
    const ratio = Number(chainPolicy().contextPreferRatio) || 1;
    const need = Math.ceil(ctx * ratio);
    const win = modelWindowOf(provider, model);
    return win <= 0 || win >= need; // 没配窗口的档不参与判断（与 chainIndexForContext 同口径）
  }

  return visionTierFitsContext;
}
