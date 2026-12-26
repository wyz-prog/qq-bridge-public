// 整函数搬出：applyPinnedChain（22 行，原 src/bridge.js L12549~L12570）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createApplyPinnedChain(deps) {
  const manualPinOf = deps.manualPinOf;
  const cfg = deps.cfg;

  function applyPinnedChain(chain, key) {
    const manual = manualPinOf(key);
    if (manual) {
      const name = `${manual.provider}/${manual.model}`;
      const idx = chain.findIndex((e) => `${e.provider}/${e.model}` === name);
      if (idx === 0) return chain;
      const copy = chain.slice();
      if (idx > 0) copy.splice(idx, 1);
      // 人工换到链外的档也要生效（窗口/隔离/禁付费护栏仍在 resolveModelChain 里）
      copy.unshift({ provider: manual.provider, model: manual.model });
      return copy;
    }
    const pin = cfg.dsh?.pinnedModel;
    if (!pin || !pin.provider || !pin.model) return chain;
    const name = `${pin.provider}/${pin.model}`;
    const idx = chain.findIndex((e) => `${e.provider}/${e.model}` === name);
    if (idx <= 0) return chain;
    const copy = chain.slice();
    const [hit] = copy.splice(idx, 1);
    copy.unshift(hit);
    return copy;
  }

  return applyPinnedChain;
}
