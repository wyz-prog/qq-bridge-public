// 整函数搬出：groupBudgetOf（41 行，原 src/bridge.js L7430~L7470）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createGroupBudgetOf(deps) {
  const resolveStopThreshold = deps.resolveStopThreshold;
  const shouldStopForBalance = deps.shouldStopForBalance;
  const log = deps.log;
  const todayFeed = deps.todayFeed;
  const cfg = deps.cfg;
  const groupBudgetReader = deps.groupBudgetReader;
  const nominalModel = deps.nominalModel;
  const balanceGuardReader = deps.balanceGuardReader;

  function groupBudgetOf(key) {
    try {
      const bc = cfg.socialV2?.groupBudget;
      if (!bc || bc.enabled === false) return null;
      if (!venueOf(key).isGroup) return null;
      // 基础日预算 vs 讨来的饭：投喂额度是**加在日预算之上**的，所以档位会随之回落
      // （比如花掉 ¥3 已经 100%，讨到 ¥1 饭就变成 ¥3/¥4 = 75% 的 save 档，又有得聊了）。
      const baseDaily = Number(bc.dailyYuan) > 0 ? Number(bc.dailyYuan) : 3;
      const fed = todayFeed();
      const dailyYuan = baseDaily + (fed.yuan || 0);
      const state = groupBudgetReader({ dailyYuan, model: nominalModel() });
      // 余额熔断：日预算每天重置，余额不会重置——券烧完之后日预算形同虚设，
      // 所以这里用真实余额做第二道闸。余额不足时把档位压成 stop（stopReason=balance），
      // 唤醒闸门/发送闸门/主动冒泡的既有 stop 逻辑全部自动生效，不需要各处单独判断。
      // 账本读不到（ok:false）一律放行：护栏宁可漏拦，不可因数据缺失误杀群聊。
      const bgc = cfg.socialV2?.balanceGuard;
      if (bgc && bgc.enabled !== false) {
        const acc = balanceGuardReader();
        // 熔断线跟随**基础**日预算（stopBelowYuan='daily' 或缺省）：讨来的饭是桥接侧
        // 虚拟额度，垫不出真 token，所以不能拿它抬高熔断线，否则余额见底还会被"喂饱"。
        const threshold = resolveStopThreshold(bgc.stopBelowYuan, baseDaily);
        if (shouldStopForBalance(acc.balanceYuan, threshold)) {
          return {
            ...state,
            tier: 'stop',
            stopReason: 'balance',
            baseDailyYuan: baseDaily,
            fedYuan: fed.yuan || 0,
            fedCount: fed.count || 0,
            balanceYuan: Math.round(acc.balanceYuan * 100) / 100,
            balanceThresholdYuan: threshold,
            balanceUpdatedAt: acc.updatedAt
          };
        }
      }
      return { ...state, baseDailyYuan: baseDaily, fedYuan: fed.yuan || 0, fedCount: fed.count || 0 };
    } catch (error) {
      log('[groupBudget] 读取失败（按放行处理）', error?.message ?? error);
      return null;
    }
  }

  return groupBudgetOf;
}
