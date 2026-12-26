// 整函数搬出：enqueuePendingWakeReasonV2（34 行，原 src/bridge.js L17334~L17367）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnqueuePendingWakeReasonV2(deps) {
  const pendingWakeTtlMsV2 = deps.pendingWakeTtlMsV2;
  const isTimerWakeReason = deps.isTimerWakeReason;
  const mergeMessageWakeReasonV2 = deps.mergeMessageWakeReasonV2;
  const pendingWakeStats = deps.pendingWakeStats;

  function enqueuePendingWakeReasonV2(st, reason, seq = st.lastUnreadSeq || 0) {
    if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
    const now = Date.now();
    const ttl = pendingWakeTtlMsV2();
    // 顺手清掉已经过期的消息类积压；无时间戳的历史数据一律视为过期。
    const before = st.pendingWakeReasons.length;
    st.pendingWakeReasons = st.pendingWakeReasons.filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (isTimerWakeReason(r.reason)) return true;
      const at = Number(r.at) || 0;
      return at > 0 && now - at <= ttl;
    });
    pendingWakeStats.expired += before - st.pendingWakeReasons.length;
    pendingWakeStats.enqueued += 1;
    // 消息类：全部折叠进同一条（C 方案）；定时器类走下面的原逻辑。
    if (!isTimerWakeReason(reason)) {
      if (mergeMessageWakeReasonV2(st, reason, seq, now)) pendingWakeStats.merged += 1;
      if (st.pendingWakeReasons.length > 20) st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
      return;
    }
    const existing = st.pendingWakeReasons.find((r) => r && r.merged !== true && r.reason === reason);
    if (existing) {
      existing.seq = Math.max(Number(existing.seq) || 0, Number(seq) || 0);
      // firstAt 是本条原因首次入队的时间：绝不能被后续消息刷新。
      // 旧实现只更新 at，用户持续发消息时队列永远「新鲜」，排队超时永远不会触发
      // （与 11-14 案例「心跳刷新导致空闲判据失效」同型）。
      existing.firstAt = Number(existing.firstAt) || Number(existing.at) || now;
      existing.at = now;
    } else {
      st.pendingWakeReasons.push({ reason, seq, at: now, firstAt: now });
    }
    // 有界队列：最多保留 20 条，防止消息洪峰下无限增长。
    if (st.pendingWakeReasons.length > 20) st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
  }

  return enqueuePendingWakeReasonV2;
}
