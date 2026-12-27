// 整函数搬出：rebuildInFlightCollector（55 行，原 src/bridge.js L7906~L7960）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRebuildInFlightCollector(deps) {
  const createTurnCollector = deps.createTurnCollector;
  const collectors = deps.collectors;
  const log = deps.log;
  const visionWorkerSessionId = deps.visionWorkerSessionId;
  const restoredDeliveredTurns = deps.restoredDeliveredTurns;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const aiSent = deps.aiSent;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getSlangLearnerSessionId = deps.getSlangLearnerSessionId;
  const getState = deps.getState;

  function rebuildInFlightCollector(sessionId, records) {
    if (!Array.isArray(records) || !records.length) return;
    // 只恢复「当前映射」或后台工作者会话的回合（2026-12-08）：退役会话已经退订，
    // 但快照里可能还带着它；给它恢复 collector 只会让旧回合重新参与出站决策。
    const liveIds = Object.values(getState().sessions || {});
    const isWorker = sessionId === visionWorkerSessionId || sessionId === getSlangLearnerSessionId();
    if (!liveIds.includes(sessionId) && !isWorker) return;
    const eventOf = (entry) => (entry?.type === 'event' ? entry.event : entry);
    const eventAt = (entry, event) => Number(event?.time) || Number(entry?.at) || Number(entry?.time) || 0;
    const open = new Set();
    const openStartAt = new Map(); // turn -> 起始时间（DSH 事件自带 time；拿不到为 0）
    for (const entry of records) {
      const event = eventOf(entry);
      if (event?.type === 'turn/start') {
        open.add(event.data?.turn);
        openStartAt.set(event.data?.turn, eventAt(entry, event));
      } else if (event?.type === 'turn/end') {
        open.delete(event.data?.turn);
        openStartAt.delete(event.data?.turn);
      }
    }
    if (!open.size) return;
    const collector = createTurnCollector();
    let restored = 0;
    for (const entry of records) {
      const event = eventOf(entry);
      // 只回放未结束回合的文本来源：turn/start 建立回合，assistant/message 累积文本。
      if (event?.type !== 'turn/start' && event?.type !== 'assistant/message') continue;
      if (!open.has(event.data?.turn)) continue;
      collector.push(event);
      restored += 1;
    }
    if (!restored) return;
    collectors.set(sessionId, collector);
    // 断线前这一轮已经发过消息 → 记「已开口」。回合真正结束时按 deliveredTurn 处理，
    // 不再纠偏重投（重投 = 同一句话二次生成，对方收到两遍）。
    // 时间拿不到就不猜，保持原行为（宁可漏一次防重，也不误吞一次该救的回复）。
    const keyOfSession = Object.entries(getState().sessions || {}).find(([, sid]) => sid === sessionId)?.[0] ?? null;
    if (keyOfSession) {
      const lastSent = aiSent.lastSentAt(keyOfSession);
      for (const turn of open) {
        const startAt = openStartAt.get(turn) || 0;
        if (startAt > 0 && lastSent >= startAt) {
          if (restoredDeliveredTurns.size > 400) restoredDeliveredTurns.clear();
          restoredDeliveredTurns.add(`${sessionId}:${turn}`);
          log(`重连恢复的在途回合断线前已开过口（${sessionId}，turn ${turn}）：回合结束时不再纠偏重投`);
        }
      }
    }
    // 恢复出来的回合也必须带起始时间，否则租约对它无从生效 —— 这正是
    // 「DSH 重启后忙标记永不复位」的那条路径（issue #19）。不知道真实起点时按现在算：
    // 活着的回合会在 turn/end 清掉；真丢了的回合最多再忙一个租约期就自动解除。
    if (!v2TurnStartAt.has(sessionId)) v2TurnStartAt.set(sessionId, Date.now());
    log(`重连后恢复了进行中的回合（${sessionId}，turn ${[...open].join(',')}）`);
  }

  return rebuildInFlightCollector;
}
