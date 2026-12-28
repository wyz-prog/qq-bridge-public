// 整函数搬出：buildPrivateBegHintLine（22 行，原 src/bridge.js L6730~L6751）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildPrivateBegHintLine(deps) {
  const countBegsToday = deps.countBegsToday;
  const recentMentionsFoodOrMoney = deps.recentMentionsFoodOrMoney;
  const log = deps.log;
  const describeCooldown = deps.describeCooldown;
  const buildPrivateBegLine = deps.buildPrivateBegLine;
  const begCooldownRemainOf = deps.begCooldownRemainOf;
  const isBalanceStopped = deps.isBalanceStopped;
  const saveSocialV2State = deps.saveSocialV2State;
  const foodForwardArgs = deps.foodForwardArgs;
  const FOOD_CFG = deps.FOOD_CFG;

  function buildPrivateBegHintLine(key, st) {
    const pb = FOOD_CFG.privateBeg;
    if (!pb || pb.enabled === false || !st) return '';
    const target = pb.targets?.[key];
    if (!target) return '';                        // 只给配了称呼/台词的对象
    if (begCooldownRemainOf(st) > 0) return '';    // 冷却未过
    const times = (Array.isArray(st.begTimes) ? st.begTimes : [])
      .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > 0);
    const begCount = countBegsToday({ entries: times.map((at) => ({ at, source: 'beg' })), now: Date.now() });
    if (begCount >= FOOD_CFG.begMaxPerDay) return '';
    // 两个触发条件任一满足即可：
    //   ① 真没钱（余额熔断）—— 这是「没饭钱」的本义，不管聊到什么都该开口；
    //   ② 聊到饭/钱这类话题 —— 顺势卖个惨，是日常人设。
    const outOfMoney = isBalanceStopped();
    if (!outOfMoney && !recentMentionsFoodOrMoney(st, pb.contexts)) return '';
    st.begTimes = [...times, Date.now()].slice(-30);
    saveSocialV2State();
    const last = times.length ? times[times.length - 1] : 0;
    const minuteGap = last ? Math.round((Date.now() - last) / 60000) : 0;
    log(`[food] ${key} 私聊讨饭放行（${outOfMoney ? '余额见底' : '聊到饭/钱'}，今日第 ${begCount + 1} 次，冷却 ${describeCooldown(FOOD_CFG.begCooldownMs)}）`);
    return `${buildPrivateBegLine({ addressee: target.addressee, line: target.line, minuteGap, outOfMoney, ...foodForwardArgs() })}\n\n`;
  }

  return buildPrivateBegHintLine;
}
