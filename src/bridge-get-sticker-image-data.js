// 整函数搬出：getStickerImageData（12 行，原 src/bridge.js L4250~L4261）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGetStickerImageData(deps) {
  const findSticker = deps.findSticker;
  const syncStickerLibrary = deps.syncStickerLibrary;
  const stickerEntries = deps.stickerEntries;

  async function getStickerImageData(stickerId) {
    const synced = await syncStickerLibrary(false);
    const entry = findSticker(synced?.entries ?? stickerEntries, stickerId);
    if (!entry) {
      // 本地没有时，尝试强制刷新一次再找（收藏可能在会话过程中新增）
      const forced = await syncStickerLibrary(true);
      const entry2 = findSticker(forced?.entries ?? stickerEntries, stickerId);
      if (!entry2) throw new Error(`找不到表情 ${stickerId}，请先用 qq_tool_call({name:"qq_list_stickers", arguments:{}}) 获取有效 id`);
      return entry2;
    }
    return entry;
  }

  return getStickerImageData;
}
