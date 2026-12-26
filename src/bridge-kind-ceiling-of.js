// 整函数搬出：kindCeilingOf（19 行，原 src/bridge.js L11038~L11056）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createKindCeilingOf(deps) {
  const kindOfKey = deps.kindOfKey;
  const ceilingWarn = deps.ceilingWarn;
  const beforePaidChain = deps.beforePaidChain;
  const chainPolicy = deps.chainPolicy;
  const rawChain = deps.rawChain;

  function kindCeilingOf(key) {
    const before = beforePaidChain(key);
    if (before) return before.length - 1;
    const policy = chainPolicy();
    const raw = policy.kindCeiling && policy.kindCeiling[kindOfKey(key)];
    if (raw == null) return Infinity;
    if (String(raw) === 'before-paid') return Infinity; // 上面已告警，别再伪装成有界
    const chain = rawChain(key);
    let cap = Infinity;
    if (raw !== '' && Number.isFinite(Number(raw))) {
      cap = Number(raw); // 数字：直接当天花板索引
    } else {
      // "provider/model"：该档（含）之前都算免费段
      const i = chain.findIndex((e) => `${e.provider}/${e.model}` === String(raw));
      cap = i >= 0 ? i : Infinity;
    }
    if (cap === Infinity) { ceilingWarn(`kindCeiling[${kindOfKey(key)}]="${raw}" 未能定位免费段边界`); return Infinity; }
    return Math.max(0, Math.min(cap, chain.length - 1));
  }

  return kindCeilingOf;
}
