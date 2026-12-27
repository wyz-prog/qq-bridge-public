// 整函数搬出：visionTierPaidAllowed（9 行，原 src/bridge.js L5279~L5287）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createVisionTierPaidAllowed(deps) {
  const kindOfKey = deps.kindOfKey;
  const chainPolicy = deps.chainPolicy;

  function visionTierPaidAllowed(provider, model, key) {
    const policy = chainPolicy();
    const kind = kindOfKey(key);
    const ceiling = policy.kindCeiling && policy.kindCeiling[kind];
    if (String(ceiling) !== 'before-paid') return true;
    const paid = (policy.paidTiers || []).map(String);
    const paidProviders = (policy.paidProviders || []).map(String);
    return !paid.includes(`${provider}/${model}`) && !paidProviders.includes(String(provider));
  }

  return visionTierPaidAllowed;
}
