// 整函数搬出：appendMemeToIndex（50 行，原 src/bridge.js L4358~L4407）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAppendMemeToIndex(deps) {
  const log = deps.log;
  const crypto = deps.crypto;
  const fs = deps.fs;
  const loadMemeIndex = deps.loadMemeIndex;
  const scheduleMemeIndexRebuild = deps.scheduleMemeIndexRebuild;
  const COLLECTED_MEME_PACK = deps.COLLECTED_MEME_PACK;
  const setMemeIndexCache = deps.setMemeIndexCache;
  const setMemeIndexMtime = deps.setMemeIndexMtime;
  const MEME_INDEX_FILE = deps.MEME_INDEX_FILE;

  function appendMemeToIndex(entry, categoryDesc) {
    const idx = loadMemeIndex();
    // 关键防护：索引数组为空时**绝不能**走增量写。
    // 索引文件丢失/损坏时 loadMemeIndex 会返回空结构，此时 push 一条再写回，
    // 就把磁盘上已有的几十上百张表情从索引里"抹掉"了（文件还在，但发不出去）。
    // 这种情况交给全量重建去扫盘纠正。
    if (!Array.isArray(idx.memes) || idx.memes.length === 0) {
      log('[meme] 索引为空或不可读，改为全量重建后再用');
      scheduleMemeIndexRebuild();
      return false;
    }
    idx.memes.push(entry);
    idx.total = idx.memes.length;
    idx.counts = idx.memes.reduce((acc, m) => {
      acc[m.category] = (acc[m.category] || 0) + 1;
      return acc;
    }, {});
    idx.categories = idx.categories && typeof idx.categories === 'object' ? idx.categories : {};
    if (categoryDesc && !idx.categories[entry.category]) idx.categories[entry.category] = String(categoryDesc).slice(0, 80);
    idx.packs = Array.isArray(idx.packs) ? idx.packs : [];
    let pack = idx.packs.find((p) => p && p.id === COLLECTED_MEME_PACK);
    if (!pack) {
      pack = {
        id: COLLECTED_MEME_PACK,
        name: '鲸鲸自己收藏的',
        version: '1.0.0',
        description: 'AI 在聊天里看到并主动收藏的表情',
        license: 'unknown',
        categories: {},
        count: 0
      };
      idx.packs.push(pack);
    }
    pack.categories = pack.categories && typeof pack.categories === 'object' ? pack.categories : {};
    if (categoryDesc && !pack.categories[entry.category]) pack.categories[entry.category] = String(categoryDesc).slice(0, 80);
    pack.count = (Number(pack.count) || 0) + 1;
    try {
      const tmp = `${MEME_INDEX_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(idx, null, 2), 'utf8');
      fs.renameSync(tmp, MEME_INDEX_FILE);
      setMemeIndexCache(idx);
      setMemeIndexMtime(fs.statSync(MEME_INDEX_FILE).mtimeMs);
      return true;
    } catch (error) {
      log(`[meme] 增量写索引失败：${error?.message ?? error}`);
      setMemeIndexCache(null);
      setMemeIndexMtime(0);
      return false;
    }
  }

  return appendMemeToIndex;
}
