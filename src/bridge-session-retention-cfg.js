// 整函数搬出：sessionRetentionCfg（10 行，原 src/bridge.js L6708~L6717）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSessionRetentionCfg(deps) {
  const cfg = deps.cfg;
  const SESSION_RETENTION_DEFAULTS = deps.SESSION_RETENTION_DEFAULTS;

  function sessionRetentionCfg() {
    const raw = cfg.sessionRetention && typeof cfg.sessionRetention === 'object' ? cfg.sessionRetention : {};
    const pos = (k) => { const n = Number(raw[k]); return Number.isFinite(n) && n > 0 ? n : SESSION_RETENTION_DEFAULTS[k]; };
    return {
      archiveSupersededPrivate: raw.archiveSupersededPrivate !== false,
      quietMs: pos('quietMs'),
      sweepMinAgeMs: pos('sweepMinAgeMs'),
      sweepLimit: pos('sweepLimit'),
    };
  }

  return sessionRetentionCfg;
}
