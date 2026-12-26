// 整函数搬出：loadManualPins（14 行，原 src/bridge.js L11958~L11971）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLoadManualPins(deps) {
  const readJsonSafe = deps.readJsonSafe;
  const MANUAL_PIN_FILE = deps.MANUAL_PIN_FILE;
  const atomicWriteJson = deps.atomicWriteJson;
  const getManualPinsCache = deps.getManualPinsCache;
  const setManualPinsCache = deps.setManualPinsCache;

  function loadManualPins() {
    const now = Date.now();
    // resolveModelChain 会被选档/看板高频调用，2 秒缓存避免每个调用都读盘。
    if (getManualPinsCache().data && now - getManualPinsCache().at < 2000) return getManualPinsCache().data;
    const raw = readJsonSafe(MANUAL_PIN_FILE, null);
    const pins = raw && typeof raw === 'object' && raw.pins && typeof raw.pins === 'object' ? raw.pins : {};
    let changed = false;
    for (const [k, v] of Object.entries(pins)) {
      if (!v || !(Number(v.until) > now) || !v.provider || !v.model) { delete pins[k]; changed = true; }
    }
    if (changed) { try { atomicWriteJson(MANUAL_PIN_FILE, { pins }); } catch { /* 写不了就只在内存里生效 */ } }
    setManualPinsCache({ at: now, data: pins });
    return pins;
  }

  return loadManualPins;
}
