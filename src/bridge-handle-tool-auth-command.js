// 整函数搬出：handleToolAuthCommand（12 行，原 src/bridge.js L14884~L14895）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHandleToolAuthCommand(deps) {
  const issueToolToken = deps.issueToolToken;
  const sendToQQ = deps.sendToQQ;

  function handleToolAuthCommand(text, key, isOwner) {
    if (!isOwner) return false;
    const m = /^(?:授权|允许)\s+([A-Za-z0-9_:-]+)(?:\s+(\d+)\s*(分钟|分|m|小时|h))?\s*$/i.exec(String(text ?? '').trim());
    if (!m) return false;
    const tool = m[1];
    const n = Math.max(1, Math.min(120, Number(m[2] || 10)));
    const hour = /小时|h/i.test(m[3] || '');
    const ttl = hour ? n * 3600_000 : n * 60_000;
    issueToolToken(tool, ttl, key);
    sendToQQ(key, `已授权 ${tool}，${hour ? `${n} 小时` : `${n} 分钟`}内一次，用完作废。`).catch(() => {});
    return true;
  }

  return handleToolAuthCommand;
}
