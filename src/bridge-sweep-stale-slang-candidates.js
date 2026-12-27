// 整函数搬出：sweepStaleSlangCandidates（21 行，原 src/bridge.js L5719~L5739）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSweepStaleSlangCandidates(deps) {
  const selectStaleSlangCandidates = deps.selectStaleSlangCandidates;
  const archiveDroppedSlangEntries = deps.archiveDroppedSlangEntries;
  const defaultSlangArchiveFile = deps.defaultSlangArchiveFile;
  const log = deps.log;
  const saveSlangStore = deps.saveSlangStore;
  const slangStoreWritable = deps.slangStoreWritable;
  const cfg = deps.cfg;
  const setSlangStaleSweptAt = deps.setSlangStaleSweptAt;
  const setSlangEntries = deps.setSlangEntries;
  const SLANG_FILE = deps.SLANG_FILE;

  const getSlangStaleSweptAt = deps.getSlangStaleSweptAt;
  const getSlangEntries = deps.getSlangEntries;
  function sweepStaleSlangCandidates({ force = false } = {}) {
    if (!slangStoreWritable) return { removed: 0 };
    const days = Number(cfg.slang?.staleCandidateDays);
    if (!Number.isFinite(days) || days <= 0) return { removed: 0 };
    const now = Date.now();
    if (!force && now - getSlangStaleSweptAt() < 60 * 60 * 1000) return { removed: 0 };
    setSlangStaleSweptAt(now);
    const stale = selectStaleSlangCandidates(getSlangEntries(), {
      maxCount: 1,
      olderThan: now - days * 24 * 3600 * 1000,
      now,
    });
    if (!stale.length) return { removed: 0 };
    const staleIds = new Set(stale.map((e) => e.id));
    const archived = archiveDroppedSlangEntries(stale, defaultSlangArchiveFile(SLANG_FILE), { reason: 'stale-candidate' });
    setSlangEntries(getSlangEntries().filter((e) => !staleIds.has(e.id)));
    saveSlangStore();
    const note = archived?.ok ? `已归档到 ${archived.file}（可随时捞回）` : `⚠️ 归档失败：${archived?.error ?? 'unknown'}`;
    log(`[slang] 僵尸候选清理：移出 ${stale.length} 条（无释义、出现 ≤1 次、${days} 天未动）；${note}`);
    return { removed: stale.length, archived };
  }

  return sweepStaleSlangCandidates;
}
