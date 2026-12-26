// 整函数搬出：isDuplicateInbound（17 行，原 src/bridge.js L12986~L13002）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsDuplicateInbound(deps) {
  const inboundSeen = deps.inboundSeen;
  const INBOUND_SEEN_TTL_MS = deps.INBOUND_SEEN_TTL_MS;
  const INBOUND_SEEN_MAX = deps.INBOUND_SEEN_MAX;

  function isDuplicateInbound(key, messageId) {
    const id = String(messageId ?? '').trim();
    if (!id) return false;
    const now = Date.now();
    for (const [k, ts] of inboundSeen) {
      if (now - ts > INBOUND_SEEN_TTL_MS) inboundSeen.delete(k);
    }
    const k = `${key}|${id}`;
    if (inboundSeen.has(k)) return true;
    inboundSeen.set(k, now);
    if (inboundSeen.size > INBOUND_SEEN_MAX) {
      const drop = inboundSeen.size - INBOUND_SEEN_MAX;
      let n = 0;
      for (const kk of inboundSeen.keys()) { inboundSeen.delete(kk); if (++n >= drop) break; }
    }
    return false;
  }

  return isDuplicateInbound;
}
