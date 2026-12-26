// 整函数搬出：sessionSweepCfg（11 行，原 src/bridge.js L13477~L13487）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSessionSweepCfg(deps) {
  const cfg = deps.cfg;
  const SESSION_SWEEP_DEFAULTS = deps.SESSION_SWEEP_DEFAULTS;

  function sessionSweepCfg() {
    const raw = cfg.sessionSweep && typeof cfg.sessionSweep === 'object' ? cfg.sessionSweep : {};
    const pick = (k) => { const n = Number(raw[k]); return Number.isFinite(n) && n > 0 ? n : SESSION_SWEEP_DEFAULTS[k]; };
    return {
      enabled: raw.enabled !== false,
      intervalMs: pick('intervalMs'),
      firstDelayMs: pick('firstDelayMs'),
      minAgeMs: pick('minAgeMs'),
      limit: pick('limit'),
    };
  }

  return sessionSweepCfg;
}
