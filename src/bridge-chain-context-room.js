// 整函数搬出：chainContextRoom（16 行，原 src/bridge.js L12480~L12495）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createChainContextRoom(deps) {
  const resolveModelChain = deps.resolveModelChain;
  const chainPolicy = deps.chainPolicy;
  const modelWindowOf = deps.modelWindowOf;

  function chainContextRoom(key, ctx) {
    const out = { total: 0, fit: 0, maxWin: 0 };
    try {
      const chain = resolveModelChain(key) || [];
      const ratio = Number(chainPolicy().contextPreferRatio) || 1.3;
      const need = ctx > 0 ? Math.ceil(ctx * ratio) : 0;
      for (const t of chain) {
        if (!t || !t.provider || !t.model) continue;
        out.total += 1;
        const win = modelWindowOf(t.provider, t.model);
        if (win > out.maxWin) out.maxWin = win;
        if (win > 0 && win >= need) out.fit += 1;
      }
    } catch { /* ignore */ }
    return out;
  }

  return chainContextRoom;
}
