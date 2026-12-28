// 整函数搬出：pruneMediaCache（22 行，原 src/bridge.js L10571~L10592）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPruneMediaCache(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const setMediaCachePruneAt = deps.setMediaCachePruneAt;
  const MEDIA_CACHE_DIR = deps.MEDIA_CACHE_DIR;
  const MEDIA_CACHE_MAX_AGE_MS = deps.MEDIA_CACHE_MAX_AGE_MS;
  const MEDIA_CACHE_MAX_FILES = deps.MEDIA_CACHE_MAX_FILES;
  const MEDIA_CACHE_KEEP_FILES = deps.MEDIA_CACHE_KEEP_FILES;

  const getMediaCachePruneAt = deps.getMediaCachePruneAt;
  function pruneMediaCache() {
    const now = Date.now();
    if (now - getMediaCachePruneAt() < 10 * 60 * 1000) return;
    setMediaCachePruneAt(now);
    try {
      const entries = [];
      for (const name of fs.readdirSync(MEDIA_CACHE_DIR)) {
        const abs = path.join(MEDIA_CACHE_DIR, name);
        try { entries.push({ abs, mtimeMs: fs.statSync(abs).mtimeMs }); } catch {}
      }
      const cutoff = now - MEDIA_CACHE_MAX_AGE_MS;
      for (const e of entries) {
        if (e.mtimeMs < cutoff) { try { fs.unlinkSync(e.abs); } catch {} }
      }
      const alive = entries.filter((e) => e.mtimeMs >= cutoff).sort((a, b) => a.mtimeMs - b.mtimeMs);
      if (alive.length > MEDIA_CACHE_MAX_FILES) {
        for (const e of alive.slice(0, alive.length - MEDIA_CACHE_KEEP_FILES)) {
          try { fs.unlinkSync(e.abs); } catch {}
        }
      }
    } catch {}
  }

  return pruneMediaCache;
}
