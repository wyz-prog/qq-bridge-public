// 整函数搬出：pickBiggerWindowTier（25 行，原 src/bridge.js L13025~L13049）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPickBiggerWindowTier(deps) {
  const modelTierFailAt = deps.modelTierFailAt;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const modelWindowOf = deps.modelWindowOf;
  const isTierBlocked = deps.isTierBlocked;
  const MODEL_CHAIN_RESTORE_MS = deps.MODEL_CHAIN_RESTORE_MS;

  function pickBiggerWindowTier(key, opts = {}) {
    const chain = resolveModelChain(key);
    const cur = modelChainIndexOf(key);
    const curWin = modelWindowOf(chain[cur].provider, chain[cur].model);
    // 2026-11-20：升档必须**装得下当前上下文**，否则切过去 DSH 还要先压一次，
    // 压不出更小的摘要就再失败一次——「升档」等于白换一档继续撞墙（11-20 18:09~18:16）。
    const need = Number(opts.needTokens) > 0 ? Number(opts.needTokens) : 0;
    let best = -1;
    let bestWin = curWin;
    for (let i = 0; i < chain.length; i += 1) {
      if (i === cur) continue;
      // 跳过最近刚失败过的档：否则 longcat 挂了 → 降到 128K → 1261 → 又升回 longcat
      // → 又挂 → 又降……两档之间来回弹，每弹一次就是一个完整回合的请求。
      const failedAt = Number(modelTierFailAt.get(`${chain[i].provider}/${chain[i].model}`) || 0);
      if (failedAt && Date.now() - failedAt < MODEL_CHAIN_RESTORE_MS) continue;
      // 当天额度耗尽的档位不要升回去（否则 1261 升档逻辑会把它反复拉起来撞 402）；
      // 限流冷却中的同理。
      if (isTierBlocked(`${chain[i].provider}/${chain[i].model}`)) continue;
      const w = modelWindowOf(chain[i].provider, chain[i].model);
      if (need > 0 && w < need) continue;
      if (w > bestWin) { best = i; bestWin = w; }
    }
    if (best < 0) return null;
    return { index: best, provider: chain[best].provider, model: chain[best].model, window: bestWin, currentWindow: curWin };
  }

  return pickBiggerWindowTier;
}
