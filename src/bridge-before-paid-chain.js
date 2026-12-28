// 整函数搬出：beforePaidChain（12 行，原 src/bridge.js L10640~L10651）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBeforePaidChain(deps) {
  const kindOfKey = deps.kindOfKey;
  const ceilingWarn = deps.ceilingWarn;
  const chainPolicy = deps.chainPolicy;
  const rawChain = deps.rawChain;
  const withPromotion = deps.withPromotion;

  function beforePaidChain(key) {
    const policy = chainPolicy();
    const raw = policy.kindCeiling && policy.kindCeiling[kindOfKey(key)];
    if (raw == null || String(raw) !== 'before-paid') return null;
    const paid = policy.paidTiers || [];
    const paidProviders = policy.paidProviders || [];
    if (!paid.length && !paidProviders.length) { ceilingWarn('kindCeiling=before-paid 但 paidTiers / paidProviders 名单都为空'); return null; }
    const free = rawChain(key).filter((e) => !paid.includes(`${e.provider}/${e.model}`) && !paidProviders.includes(String(e.provider)));
    if (!free.length) { ceilingWarn('链上没有任何免费档（paidTiers 命中了全部档位）'); return null; }
    // 促销窗开着时，临期积分档排在免费段之前——群聊只在窗口期内花积分，until 一到自动消失。
    return withPromotion(free.map((e) => ({ provider: String(e.provider), model: String(e.model) })), 'group', key);
  }

  return beforePaidChain;
}
