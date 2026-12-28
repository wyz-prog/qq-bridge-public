// 整函数搬出：busyReasonV2（18 行，原 src/bridge.js L15005~L15022）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBusyReasonV2(deps) {
  const collectors = deps.collectors;
  const isWaitBusyV2 = deps.isWaitBusyV2;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const promptQueues = deps.promptQueues;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const TURN_BUSY_LEASE_MS = deps.TURN_BUSY_LEASE_MS;
  const turnLastEventAt = deps.turnLastEventAt;
  const TURN_EVENT_IDLE_BREAK_MS = deps.TURN_EVENT_IDLE_BREAK_MS;
  const state = deps.state;

  function busyReasonV2(key, st) {
    if (st?.pendingWakeTimer) return 'pendingWakeTimer';
    if (pendingWakeKeys.has(key)) return 'pendingWakeKey';
    if (isWaitBusyV2(key)) return 'waiting';
    const q = promptQueues.get(key);
    if (q?.running) return 'promptRunning';
    if (q && q.queue.length > 0) return 'promptQueued';
    const sid = state.sessions[key];
    if (sid) {
      const startedAt = Number(v2TurnStartAt.get(sid));
      if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < TURN_BUSY_LEASE_MS) return 'turn';
      if (collectors.has(sid)) {
        const lastEventAt = Number(turnLastEventAt.get(sid)) || 0;
        if (lastEventAt > 0 && Date.now() - lastEventAt < TURN_EVENT_IDLE_BREAK_MS) return 'turnAlive';
      }
    }
    return 'unknown';
  }

  return busyReasonV2;
}
