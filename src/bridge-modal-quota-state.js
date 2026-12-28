// 整函数搬出：modalQuotaState（9 行，原 src/bridge.js L4817~L4825）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createModalQuotaState(deps) {


  function modalQuotaState(cfg) {
    const d = new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; // 按本地自然月，别用 UTC 卡在月初 8 小时
    const limit = Math.max(0, Number(cfg.monthlyLimit ?? 120) || 0);
    // monthlyLimit 显式写 0 = 不限次（自建的 Cloud Studio 是按时长计费，不按条数）
    if (cfg.monthlyLimit === 0) return { month, limit: 0, used: 0, remaining: Infinity };
    const used = cfg.month === month ? Math.max(0, Number(cfg.used) || 0) : 0;
    return { month, limit, used, remaining: Math.max(0, limit - used) };
  }

  return modalQuotaState;
}
