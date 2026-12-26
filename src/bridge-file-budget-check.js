// 整函数搬出：fileBudgetCheck（12 行，原 src/bridge.js L4408~L4419）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFileBudgetCheck(deps) {
  const fileSendTimes = deps.fileSendTimes;

  function fileBudgetCheck(scopeKey, fc) {
    const now = Date.now();
    const bucket = fileSendTimes.get(scopeKey) ?? [];
    const inMinute = bucket.filter((t) => now - t < 60000);
    const inHour = bucket.filter((t) => now - t < 3600000);
    if (fc.maxPerMinute > 0 && inMinute.length + 1 > fc.maxPerMinute) {
      throw new Error(`文件发送频率超限（每分钟最多 ${fc.maxPerMinute} 个），请稍后再试`);
    }
    if (fc.maxPerHour > 0 && inHour.length + 1 > fc.maxPerHour) {
      throw new Error(`文件发送频率超限（每小时最多 ${fc.maxPerHour} 个），请稍后再试`);
    }
  }

  return fileBudgetCheck;
}
