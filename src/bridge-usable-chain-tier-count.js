// 整函数搬出：usableChainTierCount（9 行，原 src/bridge.js L10325~L10333）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createUsableChainTierCount(deps) {
  const modelWindowOf = deps.modelWindowOf;
  const isChatNoToolTier = deps.isChatNoToolTier;
  const providerFullyUncallable = deps.providerFullyUncallable;
  const isTierBlocked = deps.isTierBlocked;

  function usableChainTierCount(chain) {
    return (Array.isArray(chain) ? chain : []).filter((e) => {
      const p = String(e?.provider || '');
      const m = String(e?.model || '');
      const tier = `${p}/${m}`;
      return !!modelWindowOf(p, m) && !isChatNoToolTier(p, m)
        && !providerFullyUncallable(p) && !isTierBlocked(tier);
    }).length;
  }

  return usableChainTierCount;
}
