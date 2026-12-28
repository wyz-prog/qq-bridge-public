// 整函数搬出：countOtherUsableTiers（31 行，原 src/bridge.js L11558~L11588）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCountOtherUsableTiers(deps) {
  const modelWindowOf = deps.modelWindowOf;
  const isChatNoToolTier = deps.isChatNoToolTier;
  const providerFullyUncallable = deps.providerFullyUncallable;
  const isTierBlocked = deps.isTierBlocked;
  const cfg = deps.cfg;

  function countOtherUsableTiers(excludeTier) {
    const lists = [];
    if (Array.isArray(cfg?.dsh?.privateChain)) lists.push(cfg.dsh.privateChain);
    if (Array.isArray(cfg?.dsh?.internalChain)) lists.push(cfg.dsh.internalChain);
    if (Array.isArray(cfg?.dsh?.housekeepingChain)) lists.push(cfg.dsh.housekeepingChain);
    if (Array.isArray(cfg?.dsh?.modelChain)) lists.push(cfg.dsh.modelChain);
    const byKey = cfg?.dsh?.modelChainByKey;
    if (byKey && typeof byKey === 'object') {
      for (const v of Object.values(byKey)) if (Array.isArray(v)) lists.push(v);
    }
    // 枚举不到任何配置链（非 dsh 语境 / 配置缺失）时无法判定「是否唯一」，
    // 返回 >0 哨兵，让 quarantineTier 走原长隔离逻辑，不误降级。
    if (lists.length === 0) return 1;
    let n = 0;
    for (const list of lists) {
      for (const e of list) {
        if (!e) continue;
        const p = String(e.provider || '');
        const m = String(e.model || '');
        if (!p || !m) continue;
        const tier = `${p}/${m}`;
        if (tier === excludeTier) continue;
        if (!modelWindowOf(p, m)) continue;
        if (isChatNoToolTier(p, m)) continue;
        if (providerFullyUncallable(p)) continue;
        if (isTierBlocked(tier)) continue;
        n++;
      }
    }
    return n;
  }

  return countOtherUsableTiers;
}
