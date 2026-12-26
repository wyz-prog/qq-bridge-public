// 整函数搬出：avoidRateLimitedTier（39 行，原 src/bridge.js L14436~L14474）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAvoidRateLimitedTier(deps) {
  const rateMovedAt = deps.rateMovedAt;
  const modelChainCursor = deps.modelChainCursor;
  const logThrottled = deps.logThrottled;
  const currentContextTokens = deps.currentContextTokens;
  const chainPolicy = deps.chainPolicy;
  const isTierBlocked = deps.isTierBlocked;
  const modelWindowOf = deps.modelWindowOf;
  const chainRate = deps.chainRate;
  const cfg = deps.cfg;
  const RATE_MOVE_DWELL_MS = deps.RATE_MOVE_DWELL_MS;
  const saveModelChainState = deps.saveModelChainState;

  function avoidRateLimitedTier(key, chain, index) {
    try {
      const cur = chain[index];
      if (!cur) return index;
      const tier = `${cur.provider}/${cur.model}`;
      const prov = String(cur.provider);
      const a = chainRate.allows({ tier, provider: prov, cfg: cfg });
      if (a.ok) return index;
      const movedAt = Number(rateMovedAt.get(key) || 0);
      if (Date.now() - movedAt < RATE_MOVE_DWELL_MS) return index; // 刚挪过，先别抖
      const ctx = currentContextTokens(key);
      const need = ctx > 0 ? Math.ceil(ctx * chainPolicy().contextPreferRatio) : 0;
      for (let i = index + 1; i < chain.length; i += 1) {
        const t = chain[i];
        const cand = `${t.provider}/${t.model}`;
        const cp = String(t.provider);
        if (isTierBlocked(cand)) continue;
        const c = chainRate.allows({ tier: cand, provider: cp, cfg: cfg });
        if (!c.ok) continue;
        // 档位窗口装不下当前上下文就别赌（与并发闸同口径）
        if (need > 0) {
          const w = modelWindowOf(t.provider, t.model);
          if (!(w > 0) || w < need) continue;
        }
        modelChainCursor.set(key, i);
        rateMovedAt.set(key, Date.now());
        saveModelChainState();
        logThrottled(`rate-move:${key}`, 60_000,
          `[rate] ${key} ${tier} 频率已满（档 ${a.usedTier}/${a.tierLimit}，厂 ${a.usedProv}/${a.provLimit}，还需 ${Math.round(a.waitMs / 1000)}s），顺延到 ${cand}`);
        return i;
      }
      logThrottled(`rate-full:${key}`, 5 * 60_000,
        `[rate] ${key} 整条链 frequency 额度都满，仍在 ${tier}（本轮会等待窗口滚动）`);
      return index;
    } catch (e) {
      logThrottled('rate-error', 10 * 60_000, `[rate] 频率闸门异常，本轮保持原档：${e?.message ?? e}`);
      return index;
    }
  }

  return avoidRateLimitedTier;
}
