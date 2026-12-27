// 整函数搬出：auditAndSend（14 行，原 src/bridge.js L10519~L10532）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAuditAndSend(deps) {
  const sanitizeOutbound = deps.sanitizeOutbound;
  const log = deps.log;
  const describeHits = deps.describeHits;
  const outboundOptions = deps.outboundOptions;
  const shouldAuditKey = deps.shouldAuditKey;
  const notifyOwnerOutboundBlocked = deps.notifyOwnerOutboundBlocked;
  const sendToQQ = deps.sendToQQ;
  const appendActivity = deps.appendActivity;

  async function auditAndSend(key, text) {
    const guard = outboundOptions();
    if (guard.enabled && shouldAuditKey(key)) {
      const cleaned = sanitizeOutbound(text, guard);
      if (cleaned.blocked) {
        log(`⚠️ 回复被拦下（净化后仍疑似敏感）(${key})：${describeHits(cleaned.hits) || '未识别'}`);
        appendActivity(`${key} agent 回复净化后仍疑似敏感，未发送`);
        await notifyOwnerOutboundBlocked(key, cleaned.hits);
        return false;
      }
    }
    await sendToQQ(key, text);
    return true;
  }

  return auditAndSend;
}
