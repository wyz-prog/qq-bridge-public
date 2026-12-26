// 整函数搬出：notePendingWakeV2（17 行，原 src/bridge.js L15049~L15065）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createNotePendingWakeV2(deps) {
  const pendingWakeLogState = deps.pendingWakeLogState;
  const log = deps.log;
  const enqueuePendingWakeReasonV2 = deps.enqueuePendingWakeReasonV2;
  const armPendingWakeDrainV2 = deps.armPendingWakeDrainV2;
  const busyReasonV2 = deps.busyReasonV2;
  const PENDING_WAKE_LOG_WINDOW_MS = deps.PENDING_WAKE_LOG_WINDOW_MS;

  function notePendingWakeV2(key, st, reason, seq) {
    enqueuePendingWakeReasonV2(st, reason, seq);
    // C 方案：每次暂存都挂/复核排水定时器，队列最老一条超 90s 且无真实在途调用即让位。
    armPendingWakeDrainV2(key, st);
    const now = Date.now();
    const prev = pendingWakeLogState.get(key);
    if (prev && now - prev.at < PENDING_WAKE_LOG_WINDOW_MS) {
      prev.count++;
      prev.reasons.add(String(reason));
      return;
    }
    if (prev && prev.count > 1) {
      log(`[reserved2] 会话繁忙，期间共暂存 ${prev.count} 条唤醒原因 ${key}（${[...prev.reasons].join('/')}）`);
    }
    pendingWakeLogState.set(key, { at: now, count: 1, reasons: new Set([String(reason)]) });
    log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
  }

  return notePendingWakeV2;
}
