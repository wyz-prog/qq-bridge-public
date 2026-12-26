// 整函数搬出：drainPendingWakeV2（33 行，原 src/bridge.js L17179~L17211）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDrainPendingWakeV2(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const oldestPendingWakeAtV2 = deps.oldestPendingWakeAtV2;
  const pendingWakeMaxWaitMs = deps.pendingWakeMaxWaitMs;
  const armPendingWakeDrainV2 = deps.armPendingWakeDrainV2;
  const hasRealInflightV2 = deps.hasRealInflightV2;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const replayPendingWakeReasonsV2 = deps.replayPendingWakeReasonsV2;
  const pendingWakeStats = deps.pendingWakeStats;

  function drainPendingWakeV2(key) {
    const st = getSocialV2State(key);
    const oldest = oldestPendingWakeAtV2(st);
    if (!oldest) return;
    const waited = Date.now() - oldest;
    const maxWait = pendingWakeMaxWaitMs();
    if (waited < maxWait) {
      armPendingWakeDrainV2(key, st);
      return;
    }
    if (hasRealInflightV2(key)) {
      log(`[reserved2] ${key} 排队已超 ${Math.round(waited / 1000)}s，但仍有真实在途调用，15s 后复查`);
      const retry = setTimeout(() => {
        st.pendingWakeDrainTimer = null;
        drainPendingWakeV2(key);
      }, 15000);
      retry.unref?.();
      st.pendingWakeDrainTimer = retry;
      return;
    }
    // 拆软忙碌标记：turnAlive / pendingWakeKey 只是残留标记，不代表模型在跑。
    dropPendingWakeKey(key);
    disarmPendingWakeLease(key);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
      st.pendingWakeReason = null;
    }
    log(`[reserved2] ${key} 排队超时让位：最老消息等待 ${Math.round(waited / 1000)}s，无真实在途调用，强制回放队列`);
    pendingWakeStats.forcedDrain += 1;
    replayPendingWakeReasonsV2(key, { force: true });
    armPendingWakeDrainV2(key, st);
  }

  return drainPendingWakeV2;
}
