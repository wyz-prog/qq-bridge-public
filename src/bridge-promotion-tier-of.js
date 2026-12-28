// 整函数搬出：promotionTierOf（35 行，原 src/bridge.js L12190~L12224）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPromotionTierOf(deps) {
  const modelWindowOf = deps.modelWindowOf;
  const cfg = deps.cfg;

  function promotionTierOf(provider) {
    const lists = [];
    if (Array.isArray(cfg?.dsh?.privateChain)) lists.push(cfg.dsh.privateChain);
    if (Array.isArray(cfg?.dsh?.internalChain)) lists.push(cfg.dsh.internalChain);
    if (Array.isArray(cfg?.dsh?.housekeepingChain)) lists.push(cfg.dsh.housekeepingChain);
    if (Array.isArray(cfg?.dsh?.modelChain)) lists.push(cfg.dsh.modelChain);
    const byKey = cfg?.dsh?.modelChainByKey;
    if (byKey && typeof byKey === 'object') {
      for (const v of Object.values(byKey)) if (Array.isArray(v)) lists.push(v);
    }
    for (const list of lists) {
      for (const e of list) {
        if (!e || String(e.provider) !== String(provider)) continue;
        const model = String(e.model || '');
        if (!model || !modelWindowOf(provider, model)) continue;
        return `${provider}/${model}`;
      }
    }
    // 兜底：链上完全没有这一家，就从已登记的窗口里自己挑（窗口大的优先，视觉孪生不进聊天链）。
    const win = cfg?.dsh?.modelWindows && typeof cfg.dsh.modelWindows === 'object' ? cfg.dsh.modelWindows : null;
    if (!win) return '';
    let best = '';
    let bestWindow = -1;
    for (const key of Object.keys(win)) {
      const parts = String(key).split('/');
      const p = parts.shift() || '';
      const model = parts.join('/');
      if (p !== String(provider) || !model || /-vision$/.test(p)) continue;
      const w = modelWindowOf(provider, model);
      if (!(w > bestWindow)) continue;
      bestWindow = w;
      best = `${provider}/${model}`;
    }
    return best;
  }

  return promotionTierOf;
}
