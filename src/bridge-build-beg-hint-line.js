// 整函数搬出：buildBegHintLine（19 行，原 src/bridge.js L6597~L6615）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildBegHintLine(deps) {
  const countBegsToday = deps.countBegsToday;
  const buildBegLine = deps.buildBegLine;
  const buildPrivateBegHintLine = deps.buildPrivateBegHintLine;
  const begCooldownRemainOf = deps.begCooldownRemainOf;
  const foodForwardArgs = deps.foodForwardArgs;
  const FOOD_CFG = deps.FOOD_CFG;

  function buildBegHintLine(key, st, budget) {
    if (!FOOD_CFG.enabled) return '';
    // 私聊走独立分支：groupBudgetOf() 只认 group: 前缀，私聊拿不到 budget，
    // 下面那条 `!budget` 会把私聊直接挡掉 —— 等于私聊永远讨不到饭。
    if (venueOf(key).isPrivate) {
      return buildPrivateBegHintLine(key, st);
    }
    if (!budget) return '';
    if (budget.stopReason === 'balance') return ''; // 主账没钱，讨饭是自欺欺人
    if (!FOOD_CFG.allowTiers.includes(budget.tier)) return '';
    if (begCooldownRemainOf(st) > 0) return '';
    const times = (Array.isArray(st?.begTimes) ? st.begTimes : [])
      .map((t) => Number(t)).filter((t) => Number.isFinite(t) && t > 0);
    const begCount = countBegsToday({ entries: times.map((at) => ({ at, source: 'beg' })), now: Date.now() });
    if (begCount >= FOOD_CFG.begMaxPerDay) return '';
    const last = times.length ? times[times.length - 1] : 0;
    const minuteGap = last ? Math.round((Date.now() - last) / 60000) : 0;
    return `${buildBegLine({ remainingYuan: budget.remainingYuan, minuteGap, ...foodForwardArgs() })}\n\n`;
  }

  return buildBegHintLine;
}
