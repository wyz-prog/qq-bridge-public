// 整函数搬出：lastRoutedModel（11 行，原 src/bridge.js L12116~L12126）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLastRoutedModel(deps) {
  const tokenLedger = deps.tokenLedger;

  function lastRoutedModel(key) {
    if (!key) return null;
    try {
      const rows = tokenLedger.recent(500).filter((r) => r && r.key === key);
      if (!rows.length) return null;
      let best = rows[0];
      for (const r of rows) if (Number(r.time || 0) > Number(best.time || 0)) best = r;
      if (best?.provider && best?.model) return { provider: best.provider, model: best.model };
    } catch { /* ignore */ }
    return null;
  }

  return lastRoutedModel;
}
