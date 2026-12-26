// 整函数搬出：providerFullyUncallable（12 行，原 src/bridge.js L10571~L10582）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProviderFullyUncallable(deps) {
  const cfg = deps.cfg;

  function providerFullyUncallable(provider) {
    const bad = cfg?.dsh?.modelChainPolicy?.rotationGuard?.uncallableTiers;
    const set = new Set(Array.isArray(bad) ? bad.map(String) : []);
    if (!set.size) return false;
    const lists = [cfg?.dsh?.privateChain, cfg?.dsh?.internalChain, cfg?.dsh?.housekeepingChain, cfg?.dsh?.modelChain]
      .filter((x) => Array.isArray(x));
    const tiers = [];
    for (const l of lists) {
      for (const e of l) if (e && String(e.provider) === String(provider)) tiers.push(`${e.provider}/${e.model}`);
    }
    return tiers.length > 0 && tiers.every((t) => set.has(t));
  }

  return providerFullyUncallable;
}
