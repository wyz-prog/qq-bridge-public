// 整函数搬出：syncStickerLibrary（38 行，原 src/bridge.js L4538~L4575）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSyncStickerLibrary(deps) {
  const log = deps.log;
  const mergeStickerLibrary = deps.mergeStickerLibrary;
  const onebotHttpAction = deps.onebotHttpAction;
  const saveStickerStoreSafe = deps.saveStickerStoreSafe;
  const cfg = deps.cfg;
  const setStickerSyncedAt = deps.setStickerSyncedAt;
  const getStickerEntries = deps.getStickerEntries;
  const setStickerEntries = deps.setStickerEntries;
  const bot = deps.bot;
  const getStickerSyncedAt = deps.getStickerSyncedAt;

  async function syncStickerLibrary(force = false) {
    if (cfg.socialV2?.sticker?.enabled === false) return null;
    const rawTtl = Number(cfg.socialV2?.sticker?.syncTtlMs);
    const ttl = Number.isFinite(rawTtl) ? Math.max(0, rawTtl) : 60000;
    const now = Date.now();
    if (!force && getStickerSyncedAt() && now - getStickerSyncedAt() < ttl) {
      return { entries: getStickerEntries(), syncedAt: getStickerSyncedAt(), fromCache: true };
    }
    try {
      const count = Math.min(500, Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100));
      let response;
      let via = 'ws';
      try {
        response = await bot.request('fetch_custom_face_detail', { count });
        if (!response || response.status !== 'ok' || response.retcode !== 0) {
          throw new Error(`fetch_custom_face_detail 失败: ${response?.wording || response?.retcode || 'unknown'}`);
        }
      } catch (wsError) {
        // WS 失败 ⇒ 立刻用 HTTP 再问一次同一个 action（语义相同，token 可能不同但同一账号）。
        log(`[sticker] WS 同步不可用（${wsError?.message ?? wsError}），改走 OneBot HTTP 兜底`);
        response = await onebotHttpAction('fetch_custom_face_detail', { count });
        via = 'http';
      }
      // 只有拿到合法数组才允许合并；data 缺失/异常时不能拿空数组清空本地 QQ 表情库。
      if (!Array.isArray(response.data)) {
        throw new Error('fetch_custom_face_detail 返回 data 不是数组，已放弃同步');
      }
      const fetched = response.data;
      setStickerEntries(mergeStickerLibrary(getStickerEntries(), fetched, { complete: fetched.length < count }));
      setStickerSyncedAt(Date.now());
      saveStickerStoreSafe();
      log(`[sticker] 已同步 QQ 收藏表情 ${fetched.length} 个（本地库 ${getStickerEntries().length} 条，via ${via}）`);
      return { entries: getStickerEntries(), syncedAt: getStickerSyncedAt(), fromCache: false, via };
    } catch (error) {
      log(`[sticker] 同步收藏表情失败: ${error?.message ?? error}`);
      return null;
    }
  }

  return syncStickerLibrary;
}
