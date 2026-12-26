// 整函数搬出：recordDeliveryFailure（13 行，原 src/bridge.js L3134~L3146）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordDeliveryFailure(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const log = deps.log;
  const DELIVERY_FAIL_FILE = deps.DELIVERY_FAIL_FILE;
  const readJsonSafe = deps.readJsonSafe;
  const atomicWriteJson = deps.atomicWriteJson;

  function recordDeliveryFailure(key, errText) {
    try {
      fs.mkdirSync(path.dirname(DELIVERY_FAIL_FILE), { recursive: true });
      const now = Date.now();
      const prev = readJsonSafe(DELIVERY_FAIL_FILE, []);
      const list = Array.isArray(prev) ? prev : [];
      list.push({ at: now, key: String(key || ''), error: String(errText || '').slice(0, 300) });
      const kept = list.filter((x) => x && now - Number(x.at || 0) < 7 * 24 * 3600 * 1000).slice(-100);
      atomicWriteJson(DELIVERY_FAIL_FILE, kept);
    } catch (error) {
      log(`[butler] 投递失败台账写入失败：${error?.message ?? error}`);
    }
  }

  return recordDeliveryFailure;
}
