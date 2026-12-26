// 整函数搬出：chainIndexForContext（39 行，原 src/bridge.js L14386~L14424）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createChainIndexForContext(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const log = deps.log;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const currentContextTokens = deps.currentContextTokens;
  const chainPolicy = deps.chainPolicy;
  const modelWindowOf = deps.modelWindowOf;
  const isTierBlocked = deps.isTierBlocked;
  const isChatNoToolTier = deps.isChatNoToolTier;
  const saveModelChainState = deps.saveModelChainState;

  function chainIndexForContext(key, ctxOverride) {
    const chain = resolveModelChain(key);
    const idx = modelChainIndexOf(key);
    // ctxOverride 只为测试与「已知道上下文体积」的调用方留口子，生产路径不传。
    const ctx = ctxOverride != null ? Math.max(0, Number(ctxOverride) || 0) : currentContextTokens(key);
    if (!ctx || idx < 0 || idx >= chain.length) return idx;
    const need = Math.ceil(ctx * chainPolicy().contextPreferRatio);
    const winAt = (i) => modelWindowOf(chain[i].provider, chain[i].model);
    const curWin = winAt(idx);
    // 没配窗口的档不参与判断（乐观沿用，否则会把整条链都判成不可用）
    if (curWin <= 0 || curWin >= need) return idx;
    for (let i = idx + 1; i < chain.length; i += 1) {
      if (isTierBlocked(`${chain[i].provider}/${chain[i].model}`)) continue;
      // 不会调工具的档不接主档：宁可换小窗口能干活的档，也不换大窗口只会独白的档。
      if (isChatNoToolTier(chain[i].provider, chain[i].model)) continue;
      const w = winAt(i);
      if (w >= need) {
        modelChainCursor.set(key, i);
        log(`[modelChain] ${key} 上下文 ${Math.round(ctx / 1000)}K 装不进 ${chain[idx].model}（窗口 ${Math.round(curWin / 1000)}K，需 ${Math.round(need / 1000)}K），选档直接跳到 ${chain[i].provider}/${chain[i].model}（${Math.round(w / 1000)}K）`);
        saveModelChainState();
        return i;
      }
    }
    let best = -1;
    let bestWin = curWin;
    for (let i = 0; i < chain.length; i += 1) {
      if (isTierBlocked(`${chain[i].provider}/${chain[i].model}`)) continue;
      if (isChatNoToolTier(chain[i].provider, chain[i].model)) continue;
      const w = winAt(i);
      if (w > bestWin) { best = i; bestWin = w; }
    }
    if (best >= 0) {
      modelChainCursor.set(key, best);
      log(`[modelChain] ${key} 上下文 ${Math.round(ctx / 1000)}K 超过全链可用窗口，取最大档 ${chain[best].provider}/${chain[best].model}（${Math.round(bestWin / 1000)}K）`);
      saveModelChainState();
      return best;
    }
    return idx;
  }

  return chainIndexForContext;
}
