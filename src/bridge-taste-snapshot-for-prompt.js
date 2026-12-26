// 整函数搬出：tasteSnapshotForPrompt（8 行，原 src/bridge.js L3822~L3829）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTasteSnapshotForPrompt(deps) {
  const tasteCfg = deps.tasteCfg;
  const tasteStore = deps.tasteStore;

  function tasteSnapshotForPrompt() {
    const tcfg = tasteCfg();
    const all = tasteStore.list({ limit: 80, cfg: tcfg });
    return {
      likes: all.filter((x) => x.kind === 'like').sort((a, b) => b.sentiment - a.sentiment).slice(0, tcfg.promptMaxLikes),
      hates: all.filter((x) => x.kind === 'hate').sort((a, b) => a.sentiment - b.sentiment).slice(0, tcfg.promptMaxHates)
    };
  }

  return tasteSnapshotForPrompt;
}
