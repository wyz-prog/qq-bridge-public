// 整函数搬出：oldestPendingWakeAtV2（10 行，原 src/bridge.js L14387~L14396）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createOldestPendingWakeAtV2(deps) {
  const isTimerWakeReason = deps.isTimerWakeReason;

  function oldestPendingWakeAtV2(st) {
    const q = Array.isArray(st?.pendingWakeReasons) ? st.pendingWakeReasons : [];
    let oldest = 0;
    for (const r of q) {
      if (!r || typeof r !== 'object') continue;
      // staleUnread（未读积压兜底）必须参与排队超时判定。它被归进 TIMER_WAKE_REASONS
      // 只是为了 replay 时按「定时器语义」不被 unread seq 判丢掉，但它承载的是**真实未读**。
      // 若这里也按 timer 类跳过，就会出现：单她闸把它记进队列 → 没人 arm 排水定时器 →
      // 群里一直有未读、私聊早已空闲，群唤醒却永远只是「只记一笔」，只能靠人手动叫
      // （2026-12-26 实测：群 16 条未读静置 3 分钟、私聊 15:59 已回完，兜底每轮触发却从不让位）。
      const isStaleUnread = r.reason === 'staleUnread'
        || (Array.isArray(r.reasons) && r.reasons.includes('staleUnread'));
      if (isTimerWakeReason(r.reason) && !isStaleUnread) continue;
      const t = Number(r.firstAt || r.at) || 0;
      if (t > 0 && (!oldest || t < oldest)) oldest = t;
    }
    return oldest;
  }

  return oldestPendingWakeAtV2;
}
