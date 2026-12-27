// 整函数搬出：recordToolCallAxis（17 行，原 src/bridge.js L14494~L14510）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordToolCallAxis(deps) {
  const toolTurnSeq = deps.toolTurnSeq;
  const toolTurnStep = deps.toolTurnStep;
  const toolCallAxis = deps.toolCallAxis;

  function recordToolCallAxis(sessionId, callId) {
    const turn = toolTurnSeq.get(sessionId) ?? 0;
    const step = (toolTurnStep.get(sessionId) || 0) + 1;
    toolTurnStep.set(sessionId, step);
    if (callId != null) {
      let m = toolCallAxis.get(sessionId);
      if (!m) { m = new Map(); toolCallAxis.set(sessionId, m); }
      m.set(String(callId), { turn, step });
      // 防泄漏：一轮里最多几十个调用，留 200 足够；超出就丢最早的。
      while (m.size > 200) {
        const oldest = m.keys().next().value;
        if (oldest === undefined) break;
        m.delete(oldest);
      }
    }
    return { turn, step };
  }

  return recordToolCallAxis;
}
