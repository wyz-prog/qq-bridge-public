// 整函数搬出：clampKindCeiling（16 行，原 src/bridge.js L10853~L10868）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createClampKindCeiling(deps) {
  const kindCeilingOf = deps.kindCeilingOf;
  const resolveModelChain = deps.resolveModelChain;
  const isTierBlocked = deps.isTierBlocked;
  const modelWindowOf = deps.modelWindowOf;

  function clampKindCeiling(key, idx) {
    const ceil = kindCeilingOf(key);
    const chain = resolveModelChain(key);
    const limit = Math.min(ceil === Infinity ? chain.length - 1 : ceil, chain.length - 1);
    if (idx <= limit) return idx;
    // 越界（如旧状态里残留的付费档下标）：退到免费段内窗口最大的可用档；
    // 免费段全被隔离就停在天花板那档（宁可短暂不回话，也不付费）。
    let best = limit;
    let bestWin = -1;
    for (let i = 0; i <= limit; i += 1) {
      if (isTierBlocked(`${chain[i].provider}/${chain[i].model}`)) continue;
      const w = modelWindowOf(chain[i].provider, chain[i].model);
      if (w > bestWin) { bestWin = w; best = i; }
    }
    return best;
  }

  return clampKindCeiling;
}
