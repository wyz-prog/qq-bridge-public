// 整函数搬出：otherFailureKeysOf（10 行，原 src/bridge.js L11328~L11337）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createOtherFailureKeysOf(deps) {
  const recentTierFailKeys = deps.recentTierFailKeys;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;

  function otherFailureKeysOf(tier, key, now = Date.now()) {
    const m = recentTierFailKeys.get(tier);
    if (!m) return 0;
    const win = adaptiveRegulateCfg().badWindowMs;
    let n = 0;
    for (const [k, at] of m) {
      if (k !== String(key) && now - Number(at) <= win) n += 1;
    }
    return n;
  }

  return otherFailureKeysOf;
}
