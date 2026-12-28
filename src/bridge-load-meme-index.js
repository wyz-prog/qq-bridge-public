// 整函数搬出：loadMemeIndex（17 行，原 src/bridge.js L3233~L3249）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLoadMemeIndex(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const getMemeIndexCache = deps.getMemeIndexCache;
  const setMemeIndexCache = deps.setMemeIndexCache;
  const getMemeIndexMtime = deps.getMemeIndexMtime;
  const setMemeIndexMtime = deps.setMemeIndexMtime;
  const MEME_INDEX_FILE = deps.MEME_INDEX_FILE;

  function loadMemeIndex() {
    const empty = { total: 0, memes: [], categories: {}, counts: {}, packs: [], oversized: 0 };
    try {
      const stat = fs.statSync(MEME_INDEX_FILE);
      if (getMemeIndexCache() && stat.mtimeMs === getMemeIndexMtime()) return getMemeIndexCache();
      const parsed = JSON.parse(fs.readFileSync(MEME_INDEX_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (!parsed || !Array.isArray(parsed.memes)) throw new Error('索引结构异常（memes 不是数组）');
      setMemeIndexCache(parsed);
      setMemeIndexMtime(stat.mtimeMs);
      return parsed;
    } catch (error) {
      if (!getMemeIndexCache()) {
        log(`[meme] 本地表情库不可用（${error?.message ?? error}）；请先运行 node scripts/build-meme-index.mjs`);
      }
      return getMemeIndexCache() || empty;
    }
  }

  return loadMemeIndex;
}
