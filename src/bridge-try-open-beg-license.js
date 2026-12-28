// 整函数搬出：tryOpenBegLicense（26 行，原 src/bridge.js L6698~L6723）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTryOpenBegLicense(deps) {
  const countBegsToday = deps.countBegsToday;
  const planBeg = deps.planBeg;
  const begLicenseActive = deps.begLicenseActive;
  const saveSocialV2State = deps.saveSocialV2State;
  const FOOD_CFG = deps.FOOD_CFG;

  function tryOpenBegLicense(key, st, budget) {
    if (!FOOD_CFG.enabled) return { allow: false, reason: 'disabled' };
    if (!st) return { allow: false, reason: 'no-state' };
    const now = Date.now();
    const begTimes = (Array.isArray(st.begTimes) ? st.begTimes : [])
      .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > 0);
    const begCountToday = countBegsToday({ entries: begTimes.map((at) => ({ at, source: 'beg' })), now });
    const plan = planBeg({
      tier: budget?.tier,
      stopReason: budget?.stopReason,
      enabled: FOOD_CFG.enabled,
      now,
      lastBegAt: begTimes.length ? begTimes[begTimes.length - 1] : 0,
      begCountToday,
      cooldownMs: FOOD_CFG.begCooldownMs,
      maxPerDay: FOOD_CFG.begMaxPerDay,
      allowTiers: FOOD_CFG.allowTiers
    });
    if (!plan.allow) return { ...plan, begCountToday };
    if (begLicenseActive({ license: st.begLicense, now })) {
      return { allow: true, reason: 'reuse', begCountToday };
    }
    st.begLicense = { at: now, used: 0, ttlMs: FOOD_CFG.begLicenseTtlMs };
    saveSocialV2State();
    return { allow: true, reason: 'ok', begCountToday };
  }

  return tryOpenBegLicense;
}
