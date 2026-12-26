// 整函数搬出：notifyOwnerOutboundBlocked（12 行，原 src/bridge.js L9851~L9862）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createNotifyOwnerOutboundBlocked(deps) {
  const describeHits = deps.describeHits;
  const log = deps.log;
  const sendToQQ = deps.sendToQQ;
  const cfg = deps.cfg;

  async function notifyOwnerOutboundBlocked(key, hits) {
    const ownerQQ = String(cfg.ownerQQ ?? '');
    if (!ownerQQ) return;
    const ownerKey = `private:${ownerQQ}`;
    if (key === ownerKey) return;                       // 本来就是发给老大的，不必再通知
    if (cfg.security?.interceptNotify === false) return;
    try {
      await sendToQQ(ownerKey, `⚠️ 有一条发给 ${key} 的回复里有我处理不掉的敏感内容（${describeHits(hits) || '未识别'}），我没发出去。`);
    } catch (error) {
      log(`通知老大「出站拦截」失败：${error?.message ?? error}`);
    }
  }

  return notifyOwnerOutboundBlocked;
}
