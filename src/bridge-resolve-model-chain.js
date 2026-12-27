// 整函数搬出：resolveModelChain（35 行，原 src/bridge.js L13899~L13933）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveModelChain(deps) {
  const promoKindOf = deps.promoKindOf;
  const beforePaidChain = deps.beforePaidChain;
  const rawChain = deps.rawChain;
  const kindCeilingOf = deps.kindCeilingOf;
  const manualPinOf = deps.manualPinOf;
  const withPromotion = deps.withPromotion;
  const chatNoToolTiers = deps.chatNoToolTiers;
  const chatLedgerTextOnly = deps.chatLedgerTextOnly;
  const isChatNoToolTier = deps.isChatNoToolTier;
  const chatEligibleTier = deps.chatEligibleTier;

  function resolveModelChain(key) {
    // 群聊禁付费：**只在这里把可用链收敛到免费段**。
    // 链指纹(chainSignature)、落盘恢复、选档(chainIndexForContext)、升降级(pickUpgradeTarget/
    // advanceModelChain/pickBiggerWindowTier)、parkOnAllFailed 用的全是这个函数，
    // 一次收口全部生效，不会出现「某个隐藏分支偷偷又选回付费档」。
    const before = beforePaidChain(key);
    if (before) return before.filter(chatEligibleTier);
    const chain = rawChain(key).filter(chatEligibleTier);
    const ceil = kindCeilingOf(key);
    const base = ceil === Infinity
      ? chain
      : (() => {
        const end = Math.min(ceil + 1, chain.length);
        return end >= chain.length ? chain : chain.slice(0, end);
      })();
    // 促销作用于所有「花积分的地方」：私聊、群聊，以及内部任务链。
    // 2026-11-19 老大「权限最大」：以前 internal:/housekeeping: 不参与，qoder 这类
    // 只在后台链的池就永远烧不掉；现在内部链也把临期档顶到链首。
    const pk = promoKindOf(key);
    // 老大当天手动换过 → 他的选择高于「临期积分促销」：今天不再被促销顶走。
    const withPromo = (pk && !manualPinOf(key)) ? withPromotion(base, pk, key) : base;
    // 「不会调工具」的档只能当兜底：不管配置里写到第几位（含促销把它顶上来），
    // 聊天链（private/group）一律把它沉到链尾，保证首选永远是会调工具的档。
    // 只做聊天链：内部/杂活链没有「必须调工具」的约束，不动它们的成本结构。
    if (pk !== 'private' && pk !== 'group') return withPromo;
    // 早退判据必须合并静态名单与台账第三源：任一源非空都要走沉尾，
    // 否则静态集为空但台账有 text-only 档时，台账档会被当成可用档顶到前排。
    const ledgerSet = chatLedgerTextOnly ? chatLedgerTextOnly() : null;
    if (!chatNoToolTiers().size && !(ledgerSet && ledgerSet.size)) return withPromo;
    const usable = [];
    const parked = [];
    for (const e of withPromo) {
      (isChatNoToolTier(e.provider, e.model) ? parked : usable).push(e);
    }
    // 全是（或没有）noTool 档时保持原样，别把链清空。
    if (!parked.length || !usable.length) return withPromo;
    return usable.concat(parked);
  }

  return resolveModelChain;
}
