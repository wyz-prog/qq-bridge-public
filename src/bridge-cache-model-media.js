// 整函数搬出：cacheModelMedia（17 行，原 src/bridge.js L10253~L10269）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCacheModelMedia(deps) {
  const fs = deps.fs;
  const crypto = deps.crypto;
  const path = deps.path;
  const mediaCacheExt = deps.mediaCacheExt;
  const log = deps.log;
  const pruneMediaCache = deps.pruneMediaCache;
  const MEDIA_CACHE_DIR = deps.MEDIA_CACHE_DIR;

  function cacheModelMedia(buffer, mimeType) {
    try {
      if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
      fs.mkdirSync(MEDIA_CACHE_DIR, { recursive: true });
      const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
      const abs = path.join(MEDIA_CACHE_DIR, `${hash}${mediaCacheExt(mimeType)}`);
      try {
        if (fs.statSync(abs).size === buffer.length) return abs;
      } catch {}
      fs.writeFileSync(abs, buffer);
      pruneMediaCache();
      return abs;
    } catch (error) {
      log(`[media] 落盘失败（不影响内联返回）：${error?.message ?? error}`);
      return null;
    }
  }

  return cacheModelMedia;
}
