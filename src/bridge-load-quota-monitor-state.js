// 整函数搬出：loadQuotaMonitorState（21 行，原 src/bridge.js L11806~L11826）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLoadQuotaMonitorState(deps) {
  const fs = deps.fs;
  const QUOTA_MONITOR_PATH = deps.QUOTA_MONITOR_PATH;
  const quotaMonitorState = deps.quotaMonitorState;

  function loadQuotaMonitorState() {
    try {
      if (!fs.existsSync(QUOTA_MONITOR_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(QUOTA_MONITOR_PATH, 'utf8'));
      quotaMonitorState.lastRunAt = Number(raw?.lastRunAt) || 0;
      quotaMonitorState.results = raw?.results && typeof raw.results === 'object' ? raw.results : {};
      quotaMonitorState.tiers = raw?.tiers && typeof raw.tiers === 'object' ? raw.tiers : {};
      const pu = raw?.probeUsage;
      if (pu && typeof pu === 'object') {
        quotaMonitorState.probeUsage = {
          day: String(pu.day || ''),
          total: Number(pu.total) || 0,
          byTarget: pu.byTarget && typeof pu.byTarget === 'object' ? pu.byTarget : {},
          // 近 7 天日总量：跨天时把前一天归档，日报要能报「昨日探针次数」。
          history: Array.isArray(pu.history) ? pu.history.slice(-7) : [],
        };
      }
    } catch {
      /* 状态文件坏了不影响主流程 */
    }
  }

  return loadQuotaMonitorState;
}
