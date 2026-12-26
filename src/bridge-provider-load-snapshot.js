// 整函数搬出：providerLoadSnapshot（9 行，原 src/bridge.js L11845~L11853）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProviderLoadSnapshot(deps) {
  const tierLoadSnapshot = deps.tierLoadSnapshot;

  function providerLoadSnapshot(load = null) {
    const src = load || tierLoadSnapshot();
    const byProv = new Map();
    for (const [tier, n] of src) {
      const p = String(tier).split('/')[0];
      byProv.set(p, (byProv.get(p) || 0) + Number(n || 0));
    }
    return byProv;
  }

  return providerLoadSnapshot;
}
