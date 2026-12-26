// 整函数搬出：searchMemes（34 行，原 src/bridge.js L3300~L3333）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSearchMemes(deps) {
  const loadMemeIndex = deps.loadMemeIndex;
  const resolveMemeFile = deps.resolveMemeFile;
  const aliasCategoriesFor = deps.aliasCategoriesFor;
  const memePublicView = deps.memePublicView;
  const cfg = deps.cfg;

  function searchMemes({ category = '', query = '', limit = 30 } = {}) {
    const idx = loadMemeIndex();
    const maxBytes = Number(cfg.socialV2?.memes?.maxBytes) || 8388608;
    const cat = String(category || '').trim().toLowerCase();
    const q = String(query || '').trim().toLowerCase();
    let list = idx.memes.filter((m) => resolveMemeFile(m.rel));
    if (cat) list = list.filter((m) => String(m.category).toLowerCase() === cat);
    if (q) {
      const qHitCategory = Object.entries(idx.categories || {})
        .filter(([k, v]) => String(v || '').toLowerCase().includes(q))
        .map(([k]) => k);
      const aliasCats = aliasCategoriesFor(q);
      const allowedCats = new Set([...qHitCategory, ...aliasCats]);
      list = list.filter((m) =>
        String(m.label).toLowerCase().includes(q) ||
        String(m.category).toLowerCase().includes(q) ||
        allowedCats.has(m.category)
      );
    }
    // 可发的排前面；同优先级内按体积升序（小图发得快、更不容易撞上限）
    list = [...list].sort((a, b) => {
      const ao = a.bytes > maxBytes ? 1 : 0;
      const bo = b.bytes > maxBytes ? 1 : 0;
      if (ao !== bo) return ao - bo;
      return a.bytes - b.bytes;
    });
    const limitN = Math.max(1, Math.min(100, Number(limit) || 30));
    return {
      total: list.length,
      truncated: list.length > limitN,
      items: list.slice(0, limitN).map(memePublicView),
      _all: list
    };
  }

  return searchMemes;
}
