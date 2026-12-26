// 整函数搬出：adaptiveRegulateCfg（14 行，原 src/bridge.js L11546~L11559）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAdaptiveRegulateCfg(deps) {
  const cfg = deps.cfg;
  const ADAPTIVE_REGULATE_DEFAULTS = deps.ADAPTIVE_REGULATE_DEFAULTS;

  function adaptiveRegulateCfg() {
    const raw = cfg.dsh?.adaptiveRegulate;
    if (!raw || typeof raw !== 'object') return ADAPTIVE_REGULATE_DEFAULTS;
    const num = (k) => { const n = Number(raw[k]); return Number.isFinite(n) && n > 0 ? n : ADAPTIVE_REGULATE_DEFAULTS[k]; };
    return {
      enabled: raw.enabled !== false,
      badWindowMs: num('badWindowMs'), badThreshold: num('badThreshold'),
      ownFailThreshold: num('ownFailThreshold'), reactiveMinDwellMs: num('reactiveMinDwellMs'),
      upgradeQuietAfterFailMs: num('upgradeQuietAfterFailMs'),
      upgradeCheckConcurrency: raw.upgradeCheckConcurrency !== false,
      upgradeMaxPerRound: Math.max(1, num('upgradeMaxPerRound')),
      dailyWallAutoRelease: raw.dailyWallAutoRelease !== false,
    };
  }

  return adaptiveRegulateCfg;
}
