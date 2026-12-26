// 整函数搬出：desktopPickerStatus（26 行，原 src/bridge.js L13023~L13048）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDesktopPickerStatus(deps) {
  const DESKTOP_PICKER_STATUS_PATH = deps.DESKTOP_PICKER_STATUS_PATH;
  const DESKTOP_PICKER_FRESH_MS = deps.DESKTOP_PICKER_FRESH_MS;
  const readJsonSafe = deps.readJsonSafe;

  function desktopPickerStatus() {
    try {
      const raw = readJsonSafe(DESKTOP_PICKER_STATUS_PATH, null);
      if (!raw || !Number(raw.at)) return null;
      const age = Date.now() - Number(raw.at);
      if (!(age >= 0 && age < DESKTOP_PICKER_FRESH_MS)) return null;
      const inflight = {};
      for (const [k, v] of Object.entries(raw.inflight || {})) {
        const n = Number(v);
        if (n > 0) inflight[String(k)] = n;
      }
      return {
        at: Number(raw.at),
        ageMs: age,
        pid: Number(raw.pid) || 0,
        version: String(raw.version || ''),
        mode: String(raw.mode || ''),
        inflight,
        providers: raw.providers && typeof raw.providers === 'object' ? raw.providers : {},
        hidden: raw.hidden && typeof raw.hidden === 'object' ? raw.hidden : {},
        aliases: raw.aliases && typeof raw.aliases === 'object' ? raw.aliases : {},
      };
    } catch {
      return null;
    }
  }

  return desktopPickerStatus;
}
