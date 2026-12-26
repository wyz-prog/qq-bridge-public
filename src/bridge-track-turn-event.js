// 整函数搬出：trackTurnEvent（31 行，原 src/bridge.js L17367~L17397）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTrackTurnEvent(deps) {
  const pendingRotateOnTurnStart = deps.pendingRotateOnTurnStart;
  const collectors = deps.collectors;
  const createTurnCollector = deps.createTurnCollector;
  const currentContextTokens = deps.currentContextTokens;
  const compactionTriggerTokens = deps.compactionTriggerTokens;
  const compactionGuardCfg = deps.compactionGuardCfg;
  const scheduleSessionRotateBeforeCompaction = deps.scheduleSessionRotateBeforeCompaction;
  const runPendingRetire = deps.runPendingRetire;
  const maybeRotateBeforeCompaction = deps.maybeRotateBeforeCompaction;
  const turnLastEventAt = deps.turnLastEventAt;
  const reverse = deps.reverse;
  const turnWaitCounts = deps.turnWaitCounts;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const canonicalV2Key = deps.canonicalV2Key; // gitleaks:allow（函数名，不是密钥）

  function trackTurnEvent(sessionId, event) {    // 记下这个会话最后一次**有事件**的时刻：判忙要靠它区分「回合还活着」和
    // 「回合早死了只是 collector 没清」（2026-10-31）。
    // 没有它，3 分钟租约一过就放行，而 DSH 侧回合其实还在跑 —— 投递进去只能排队，
    // 就是老大截图里那条「2 条排队消息」。
    if (event?.type === 'turn/start') {
      turnLastEventAt.set(sessionId, Date.now());
      // 新回合开始 → 清零上一回合的等待计数（同会话串行投递，不会串轮）
      const waitKey = reverse.get(sessionId);
      if (waitKey) turnWaitCounts.delete(canonicalV2Key(waitKey) ?? waitKey);
      // 补欠换本子（2026-12-13，见 26993）：延后不能忘 —— 忘了就带着 105K 撞 DSH 连环压缩（第二次必败→整轮挂→堆积）。
      if (waitKey && pendingRotateOnTurnStart.delete(waitKey)) {
        const c = currentContextTokens(waitKey), t = compactionTriggerTokens(sessionId, waitKey), r = compactionGuardCfg().ratio || 0.95;
        if (t && c >= t * r) scheduleSessionRotateBeforeCompaction(waitKey, sessionId, `♻️ [压缩规避·补欠] ${waitKey} 上轮被延后、这轮起手 ${Math.round(c / 1000)}K 已过阈值：先换本子`);
      }
    }
    else if (collectors.has(sessionId) || event?.type === 'turn/end') turnLastEventAt.set(sessionId, Date.now());
    let collector = collectors.get(sessionId);
    if (!collector && event?.type === 'turn/start') {
      collector = createTurnCollector();
      collectors.set(sessionId, collector);
    }
    const ended = collector ? collector.push(event) : null;
    const emptyTurnEnd = !ended && event?.type === 'turn/end' && (!collector || collector.size?.() === 0);
    if (ended || emptyTurnEnd) {
      collectors.delete(sessionId);
      if (emptyTurnEnd) { v2TurnStartAt.delete(sessionId); turnLeaseNoted.delete(sessionId); }
      runPendingRetire(sessionId); // 收尾检查压缩触发点：到了就先换本子（见 maybeRotateBeforeCompaction）
      maybeRotateBeforeCompaction(sessionId);
    }
    return { collector, ended };
  }

  return trackTurnEvent;
}
