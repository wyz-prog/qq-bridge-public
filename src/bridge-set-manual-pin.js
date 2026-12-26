// 整函数搬出：setManualPin（16 行，原 src/bridge.js L12052~L12067）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSetManualPin(deps) {
  const nextLocalMidnight = deps.nextLocalMidnight;
  const log = deps.log;
  const loadManualPins = deps.loadManualPins;
  const atomicWriteJson = deps.atomicWriteJson;
  const MANUAL_PIN_FILE = deps.MANUAL_PIN_FILE;
  const setManualPinsCache = deps.setManualPinsCache;

  function setManualPin(key, provider, model, effort) {
    if (!key || !provider || !model) return null;
    const pins = loadManualPins();
    const entry = {
      provider: String(provider),
      model: String(model),
      effort: effort ? String(effort) : '',
      at: Date.now(),
      until: nextLocalMidnight(),
    };
    pins[key] = entry;
    try { atomicWriteJson(MANUAL_PIN_FILE, { pins }); } catch (e) { log(`⚠️ 手动模型钉子写盘失败（只在本次内存生效）：${e?.message ?? e}`); }
    setManualPinsCache({ at: Date.now(), data: pins });
    log(`[modelChain] 🔒 检测到手动改模型 ${key} -> ${entry.provider}/${entry.model}；今天不再自动切回（${new Date(entry.until).toLocaleString()} 后恢复链）`);
    return entry;
  }

  return setManualPin;
}
