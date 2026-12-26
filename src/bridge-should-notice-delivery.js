// 整函数搬出：shouldNoticeDelivery（11 行，原 src/bridge.js L3166~L3176）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createShouldNoticeDelivery(deps) {
  const deliveryNoticeSeen = deps.deliveryNoticeSeen;

  function shouldNoticeDelivery(key, text, ttlMs = 5 * 60_000) {
    const k = `${key}|${String(text || '').slice(0, 120)}`;
    const now = Date.now();
    const last = deliveryNoticeSeen.get(k) || 0;
    if (now - last < ttlMs) return false;
    deliveryNoticeSeen.set(k, now);
    if (deliveryNoticeSeen.size > 200) {
      for (const [kk, t] of deliveryNoticeSeen) if (now - t > ttlMs) deliveryNoticeSeen.delete(kk);
    }
    return true;
  }

  return shouldNoticeDelivery;
}
