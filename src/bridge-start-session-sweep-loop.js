// 整函数搬出：startSessionSweepLoop（32 行，原 src/bridge.js L15725~L15756）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartSessionSweepLoop(deps) {
  const log = deps.log;
  const sessionSweepCfg = deps.sessionSweepCfg;
  const sessionSweepTick = deps.sessionSweepTick;
  const cfg = deps.cfg;
  const intelligentIntegration = deps.intelligentIntegration;

  function startSessionSweepLoop() {
    const c = sessionSweepCfg();    if (!c.enabled) {
      log('机器会话自动清扫：已在 config.json（sessionSweep.enabled=false）中关闭');
      return;
    }
    const timer = setInterval(() => { void sessionSweepTick(); }, c.intervalMs);
    timer.unref?.();
    const first = setTimeout(() => { void sessionSweepTick(); }, c.firstDelayMs);
    first.unref?.();
    log(`机器会话自动清扫已挂载：${Math.round(c.firstDelayMs / 60000)} 分钟后首轮，之后每 ${Math.round(c.intervalMs / 60000)} 分钟一轮（单次上限 ${c.limit} 个，只碰 ${Math.round(c.minAgeMs / 3600000)} 小时未动过的机器会话）`);
    
    // 智能会话监控报告
    if (intelligentIntegration && cfg.socialV2?.intelligentSession?.enabled) {
      const reportInterval = cfg.socialV2?.intelligentSession?.monitoring?.intervalMs || 300000; // 5分钟
      const reportTimer = setInterval(() => {
        try {
          const report = intelligentIntegration.getOptimizationReport();
          log(`📊 智能会话管理报告: ${report.totalEvents}个事件, 平均窗口使用率${Math.round(report.windowManagerReport.averageUtilization * 100)}%`);
          
          // 检查是否有需要关注的会话
          for (const [sessionKey, advice] of Object.entries(report.recommendations || {})) {
            if (advice.urgency === 'high') {
              log(`🚨 高优先级会话需要关注: ${sessionKey} - ${advice.reason}`);
            }
          }
        } catch (e) {
          log(`⚠️ 智能监控报告生成失败: ${e.message}`);
        }
      }, reportInterval);
      reportTimer.unref?.();
    }
  }

  return startSessionSweepLoop;
}
