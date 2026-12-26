// 整函数搬出：mergeMessageWakeReasonV2（18 行，原 src/bridge.js L15099~L15116）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMergeMessageWakeReasonV2(deps) {
  const wakePriorityV2 = deps.wakePriorityV2;

  function mergeMessageWakeReasonV2(st, reason, seq, now) {
    const queue = st.pendingWakeReasons;
    const entry = queue.find((r) => r && r.merged === true);
    if (!entry) {
      queue.push({ merged: true, reason, reasons: [reason], seq: Number(seq) || 0, at: now, firstAt: now });
      return false;
    }
    const reasons = Array.isArray(entry.reasons) ? entry.reasons.slice() : [String(entry.reason ?? '')];
    reasons.push(reason);
    entry.reasons = [...new Set(reasons.filter(Boolean))]
      .sort((a, b) => wakePriorityV2(b) - wakePriorityV2(a))
      .slice(0, 8);
    entry.reason = entry.reasons[0] || reason;
    entry.seq = Math.max(Number(entry.seq) || 0, Number(seq) || 0);
    entry.firstAt = Number(entry.firstAt) || Number(entry.at) || now;
    entry.at = now;
    return true;
  }

  return mergeMessageWakeReasonV2;
}
