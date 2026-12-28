// 整函数搬出：startSnowlumaWatch（9 行，原 src/bridge.js L7377~L7385）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartSnowlumaWatch(deps) {
  const pollSnowlumaStatus = deps.pollSnowlumaStatus;
  const reportSnowlumaHealth = deps.reportSnowlumaHealth;
  const getSnowlumaWatchStarted = deps.getSnowlumaWatchStarted;
  const setSnowlumaWatchStarted = deps.setSnowlumaWatchStarted;
  const SNOWLUMA_STATUS_POLL_MS = deps.SNOWLUMA_STATUS_POLL_MS;

  function startSnowlumaWatch() {
    if (getSnowlumaWatchStarted()) return;
    setSnowlumaWatchStarted(true);
    // 首次延后一点，避免与启动时的连接/自愈抢时序
    setTimeout(() => { void pollSnowlumaStatus(); }, 5000);
    setInterval(() => { void pollSnowlumaStatus(); }, SNOWLUMA_STATUS_POLL_MS);
    // 边沿告警的兜底心跳：主信号（心跳 status.good）到达时会立刻评估，这里只防"心跳也没了"
    setInterval(reportSnowlumaHealth, 30_000);
  }

  return startSnowlumaWatch;
}
