// 整函数搬出：scheduleQuotaProbe（10 行，原 src/bridge.js L11576~L11585）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleQuotaProbe(deps) {
  const quotaProbeDelayMs = deps.quotaProbeDelayMs;
  const log = deps.log;
  const chainPolicy = deps.chainPolicy;
  const quotaMonitorState = deps.quotaMonitorState;
  const getQuotaMonitorTimer = deps.getQuotaMonitorTimer;
  const setQuotaMonitorTimer = deps.setQuotaMonitorTimer;
  const runQuotaMonitor = deps.runQuotaMonitor;

  function scheduleQuotaProbe() {
    const delay = quotaProbeDelayMs(quotaMonitorState.lastRunAt, Date.now(), chainPolicy().probeIntervalMs);
    setQuotaMonitorTimer(setTimeout(() => {
      setQuotaMonitorTimer(null);
      void runQuotaMonitor()
        .catch((e) => log(`[quota] 监测异常：${e?.message ?? e}`))
        .finally(scheduleQuotaProbe);
    }, delay));
    getQuotaMonitorTimer().unref?.();
  }

  return scheduleQuotaProbe;
}
