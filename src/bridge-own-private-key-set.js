// 整函数搬出：ownPrivateKeySet（8 行，原 src/bridge.js L6662~L6669）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createOwnPrivateKeySet(deps) {
  const cfg = deps.cfg;

  function ownPrivateKeySet() {
    const owner = String(cfg.ownerQQ ?? '').trim();
    const extra = Array.isArray(cfg.socialV2?.crossChat?.ownPrivateKeys)
      ? cfg.socialV2.crossChat.ownPrivateKeys.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    const base = owner ? [Number(owner)] : [];
    return new Set([...base, ...extra]);
  }

  return ownPrivateKeySet;
}
