// 整函数搬出：saveSlangStore（32 行，原 src/bridge.js L6015~L6046）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveSlangStore(deps) {
  const log = deps.log;
  const saveSlang = deps.saveSlang;
  const SLANG_MAX_ENTRIES = deps.SLANG_MAX_ENTRIES;
  const refreshArchiveShards = deps.refreshArchiveShards;
  const slangStoreWritable = deps.slangStoreWritable;
  const setSlangEntries = deps.setSlangEntries;
  const cfg = deps.cfg;
  const SLANG_FILE = deps.SLANG_FILE;
  const SLANG_ARCHIVE_FILE = deps.SLANG_ARCHIVE_FILE;
  const SLANG_ARCHIVE_DIR = deps.SLANG_ARCHIVE_DIR;

  const getSlangEntries = deps.getSlangEntries;
  function saveSlangStore() {
    if (!slangStoreWritable) {
      log('⚠️ 黑话库处于只读降级状态（启动时加载失败），本次改动不落盘');
      return;
    }
    try {
      const result = saveSlang(SLANG_FILE, getSlangEntries(), {
        // 热库容量可配（config.slang.maxEntries）：冷档已经是本地文件能查回来，
        // 这个数字只是「每轮要扫多大的热缓存」，不再是「记不记得住」的天花板。
        max: Math.max(1, Number(cfg.slang?.maxEntries) || SLANG_MAX_ENTRIES),
        // 被挤掉的词条必须先在 slang-capped-archive.jsonl 留痕才准写主库：
        // 这些词条是花 LLM 钱考究出来的，删了就再也要不回来。
        onArchiveError: (archived, dropped) => log(
          `❌ 黑话词条留痕失败（${dropped} 条无处可查！）：${archived?.file} → ${archived?.error ?? 'unknown'}`
        ),
      });
      if (result?.dropped > 0) {
        setSlangEntries(result.entries);
        const maxShown = Math.max(1, Number(cfg.slang?.maxEntries) || SLANG_MAX_ENTRIES);
        const archivedNote = result?.archived?.ok
          ? `已留痕到 ${result.archived.file}（+${result.archived.written} 条，可随时捞回）`
          : '⚠️ 留痕失败，这批词条已永久丢失';
        log(`黑话库超过 ${maxShown} 条上限，已按「已确认 > 有释义 > 高频」挤出 ${result.dropped} 条最不活跃的词条；${archivedNote}`);
        // 留痕写完了，顺手把本地分片刷新一遍：下次 qq_slang_query 就能查到这批新挤出的词。
        // 这是纯缓存重建，失败只记日志，绝不反过来让主库保存失败或丢数据。
        try {
          const refreshed = refreshArchiveShards(SLANG_ARCHIVE_FILE, SLANG_ARCHIVE_DIR);
          if (!refreshed?.ok) log(`⚠️ 黑话冷档分片刷新失败（不影响主库）：${refreshed?.error ?? 'unknown'}`);
        } catch (error) { log('黑话冷档分片刷新异常（不影响主库）:', error?.message ?? error); }
      }
    } catch (error) { log('保存黑话库失败:', error?.message ?? error); }
  }

  return saveSlangStore;
}
