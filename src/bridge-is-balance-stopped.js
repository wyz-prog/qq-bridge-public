// 整函数搬出：isBalanceStopped（13 行，原 src/bridge.js L6458~L6470）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsBalanceStopped(deps) {
  const resolveStopThreshold = deps.resolveStopThreshold;
  const shouldStopForBalance = deps.shouldStopForBalance;
  const cfg = deps.cfg;
  const balanceGuardReader = deps.balanceGuardReader;

  function isBalanceStopped() {
    const bgc = cfg.socialV2?.balanceGuard;
    if (!bgc || bgc.enabled === false) return false;
    try {
      const acc = balanceGuardReader();
      const daily = Number(cfg.socialV2?.groupBudget?.dailyYuan) > 0
        ? Number(cfg.socialV2.groupBudget.dailyYuan) : 3;
      const threshold = resolveStopThreshold(bgc.stopBelowYuan, daily);
      return shouldStopForBalance(acc.balanceYuan, threshold);
    } catch {
      return false;
    }
  }

  return isBalanceStopped;
}
