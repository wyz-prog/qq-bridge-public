// 整函数搬出：smartRegulateCfg（19 行，原 src/bridge.js L11871~L11889）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSmartRegulateCfg(deps) {
  const SMART_REGULATE_DEFAULTS = deps.SMART_REGULATE_DEFAULTS;
  const cfg = deps.cfg;

  function smartRegulateCfg() {
    const raw = cfg.dsh?.smartRegulate;
    if (!raw || typeof raw !== 'object') return SMART_REGULATE_DEFAULTS;
    const num = (k) => { const n = Number(raw[k]); return Number.isFinite(n) && n > 0 ? n : SMART_REGULATE_DEFAULTS[k]; };
    return {
      enabled: raw.enabled !== false,
      mode: ['off', 'shadow', 'apply'].includes(raw.mode) ? raw.mode : 'apply',
      minDwellMs: num('minDwellMs'), hysteresis: num('hysteresis'),
      avoidBelow: Math.min(100, num('avoidBelow')), recoverAbove: Math.min(100, num('recoverAbove')),
      neverPaid: raw.neverPaid !== false, respectProtected: raw.respectProtected !== false,
      windowMs: num('windowMs'), logWindowMs: num('logWindowMs'),
      exploreScore: Math.min(100, num('exploreScore')),
      quotaGuardRatio: Math.min(1, num('quotaGuardRatio')),
      quotaPenalty: num('quotaPenalty'),
      quotaBonus: num('quotaBonus'),
      latencyGuardMs: num('latencyGuardMs'),
      latencyPenaltyMax: num('latencyPenaltyMax'),
    };
  }

  return smartRegulateCfg;
}
