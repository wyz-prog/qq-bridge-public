// 整函数搬出：wakeScoreConfig（8 行，原 src/bridge.js L12400~L12407）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWakeScoreConfig(deps) {
  const WAKE_SCORE_DEFAULTS = deps.WAKE_SCORE_DEFAULTS;
  const cfg = deps.cfg;

  function wakeScoreConfig() {
    const raw = cfg.social?.wakeScore ?? {};
    const scenes = { ...WAKE_SCORE_DEFAULTS.scenes };
    for (const [k, v] of Object.entries(raw.scenes ?? {})) {
      if (v && typeof v === 'object') scenes[k] = { ...(scenes[k] ?? {}), ...v };
    }
    return { ...WAKE_SCORE_DEFAULTS, ...raw, scenes };
  }

  return wakeScoreConfig;
}
