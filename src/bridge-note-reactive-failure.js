// 整函数搬出：noteReactiveFailure（9 行，原 src/bridge.js L11290~L11298）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createNoteReactiveFailure(deps) {
  const recentTierFailKeys = deps.recentTierFailKeys;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;

  function noteReactiveFailure(tier, key, now = Date.now()) {
    if (!tier) return 0;
    let m = recentTierFailKeys.get(tier);
    if (!m) { m = new Map(); recentTierFailKeys.set(tier, m); }
    m.set(String(key), now);
    const win = adaptiveRegulateCfg().badWindowMs;
    for (const [k, at] of m) if (now - Number(at) > win) m.delete(k);
    return m.size;
  }

  return noteReactiveFailure;
}
