// 整函数搬出：confirmedSlangListV2（8 行，原 src/bridge.js L5865~L5872）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createConfirmedSlangListV2(deps) {
  const SLANG_STATUS = deps.SLANG_STATUS;
  const publicSlangEntry = deps.publicSlangEntry;
  const cfg = deps.cfg;
  const slangEntries = deps.slangEntries;

  function confirmedSlangListV2() {
    const max = Math.max(1, Math.min(30, Number(cfg.slang?.injectMax) || 8));
    return slangEntries
      .filter((e) => e.status === SLANG_STATUS.CONFIRMED && e.content && e.meaning)
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, max)
      .map(publicSlangEntry);
  }

  return confirmedSlangListV2;
}
