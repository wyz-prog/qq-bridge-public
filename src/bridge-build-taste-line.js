// 整函数搬出：buildTasteLine（12 行，原 src/bridge.js L3742~L3753）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildTasteLine(deps) {
  const buildTasteContext = deps.buildTasteContext;
  const tasteEnabled = deps.tasteEnabled;
  const tasteCfg = deps.tasteCfg;
  const tasteSnapshotForPrompt = deps.tasteSnapshotForPrompt;
  const cfg = deps.cfg;
  const tasteStore = deps.tasteStore;

  function buildTasteLine() {
    if (!tasteEnabled() || cfg.socialV2?.taste?.includeInPrompt === false) return '';
    
    const tcfg = tasteCfg();
    const memeTaste = tasteStore.memeTaste();
    const ctx = buildTasteContext({
      likes: tasteSnapshotForPrompt().likes,
      hates: tasteSnapshotForPrompt().hates,
      memeStyle: memeTaste.style || ''
    }, tcfg);
    return ctx ? `${ctx}\n\n` : '';
  }

  return buildTasteLine;
}
