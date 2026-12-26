// 整函数搬出：writeTierSelection（15 行，原 src/bridge.js L13919~L13933）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWriteTierSelection(deps) {
  const log = deps.log;
  const modelPickerSnapshot = deps.modelPickerSnapshot;
  const getTierSelectionLastJson = deps.getTierSelectionLastJson;
  const setTierSelectionLastJson = deps.setTierSelectionLastJson;
  const TIER_SELECTION_FILE = deps.TIER_SELECTION_FILE;
  const atomicWriteJson = deps.atomicWriteJson;

  function writeTierSelection() {
    try {
      const snap = modelPickerSnapshot();
      // 去掉每次都会变的时间戳再比较，避免「只是 at 变了」也重写磁盘（15s 一次）
      const body = { at: 0, activeMs: snap.activeMs, tiers: snap.tiers };
      const json = JSON.stringify(body);
      if (json === getTierSelectionLastJson()) return false;
      setTierSelectionLastJson(json);
      atomicWriteJson(TIER_SELECTION_FILE, { ...body, at: snap.at });
      return true;
    } catch (e) {
      log('⚠️ 可选择性清单落盘失败：' + (e?.message ?? e));
      return false;
    }
  }

  return writeTierSelection;
}
