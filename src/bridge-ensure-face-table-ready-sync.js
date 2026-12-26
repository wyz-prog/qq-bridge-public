// 整函数搬出：ensureFaceTableReadySync（12 行，原 src/bridge.js L9778~L9789）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureFaceTableReadySync(deps) {
  const getFaceTable = deps.getFaceTable;
  const loadFaceTable = deps.loadFaceTable;
  const setFaceTable = deps.setFaceTable;
  const log = deps.log;
  const FACE_TABLE_FILE = deps.FACE_TABLE_FILE;

  function ensureFaceTableReadySync() {
    if (Array.isArray(getFaceTable()?.faces) && getFaceTable().faces.length > 0) return;
    try {
      const cached = loadFaceTable(FACE_TABLE_FILE);
      if (cached && cached.faces?.length) {
        setFaceTable( cached);
        log(`[face] 发送前补载表情表 ${cached.faces.length} 条（本地缓存）`);
      }
    } catch (error) {
      log(`[face] 发送前补载表情表失败：${error?.message ?? error}`);
    }
  }

  return ensureFaceTableReadySync;
}
