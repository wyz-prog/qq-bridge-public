// 整函数搬出：begCooldownRemainOf（9 行，原 src/bridge.js L6359~L6367）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBegCooldownRemainOf(deps) {
  const begCooldownRemain = deps.begCooldownRemain;
  const FOOD_CFG = deps.FOOD_CFG;

  function begCooldownRemainOf(st) {
    const times = (Array.isArray(st?.begTimes) ? st.begTimes : [])
      .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > 0);
    return begCooldownRemain({
      lastBegAt: times.length ? times[times.length - 1] : 0,
      now: Date.now(),
      cooldownMs: FOOD_CFG.begCooldownMs
    });
  }

  return begCooldownRemainOf;
}
