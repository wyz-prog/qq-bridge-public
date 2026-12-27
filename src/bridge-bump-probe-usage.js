// 整函数搬出：bumpProbeUsage（17 行，原 src/bridge.js L11904~L11920）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBumpProbeUsage(deps) {
  const quotaProbeDayKey = deps.quotaProbeDayKey;
  const quotaMonitorState = deps.quotaMonitorState;

  function bumpProbeUsage(target) {
    const pu = quotaMonitorState.probeUsage;
    const day = quotaProbeDayKey();
    if (pu.day !== day) {
      // 跨天先把前一天的总量归档，日报的「昨日探针」才有数可读。
      if (pu.day && Number(pu.total) > 0) {
        pu.history = Array.isArray(pu.history) ? pu.history : [];
        pu.history.push({ day: pu.day, total: Number(pu.total) || 0 });
        if (pu.history.length > 7) pu.history = pu.history.slice(-7);
      }
      pu.day = day;
      pu.total = 0;
      pu.byTarget = {};
    }
    pu.total = (Number(pu.total) || 0) + 1;
    pu.byTarget[target] = (Number(pu.byTarget[target]) || 0) + 1;
  }

  return bumpProbeUsage;
}
