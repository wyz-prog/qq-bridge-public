// 整函数搬出：applyStickerNoteV2（11 行，原 src/bridge.js L4553~L4563）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createApplyStickerNoteV2(deps) {
  const applyStickerNote = deps.applyStickerNote;
  const saveStickerStoreSafe = deps.saveStickerStoreSafe;
  const getStickerEntries = deps.getStickerEntries;
  const setStickerEntries = deps.setStickerEntries;

  function applyStickerNoteV2(stickerId, note, tags, usage) {
    const patch = {};
    if (note !== undefined && note !== null) patch.note = String(note);
    if (tags !== undefined && tags !== null) patch.tags = Array.isArray(tags) ? tags.map(String) : String(tags).split(/[,，\s]+/);
    if (usage !== undefined && usage !== null) patch.usage = String(usage);
    const updated = applyStickerNote(getStickerEntries(), stickerId, patch);
    if (!updated.entry) return null;
    setStickerEntries(updated.entries);
    saveStickerStoreSafe();
    return updated.entry;
  }

  return applyStickerNoteV2;
}
