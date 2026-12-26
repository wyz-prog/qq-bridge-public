// 整函数搬出：aliasCategoriesFor（9 行，原 src/bridge.js L3460~L3468）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAliasCategoriesFor(deps) {
  const MEME_INTENT_ALIASES = deps.MEME_INTENT_ALIASES;

  function aliasCategoriesFor(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const out = new Set();
    for (const [word, cats] of Object.entries(MEME_INTENT_ALIASES)) {
      if (q.includes(word) || word.includes(q)) for (const c of cats) out.add(c);
    }
    return [...out];
  }

  return aliasCategoriesFor;
}
