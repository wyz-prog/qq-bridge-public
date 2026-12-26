// 整函数搬出：findLocalReplyInfo（25 行，原 src/bridge.js L15147~L15171）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFindLocalReplyInfo(deps) {
  const getSocialV2State = deps.getSocialV2State;

  function findLocalReplyInfo(kind, convId, messageId, selfId) {
    try {
      const st = getSocialV2State(`${kind}:${convId}`);
      const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
      for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        if (!m || m.messageId == null || String(m.messageId) !== String(messageId)) continue;
        const text = String(m.plain ?? m.text ?? '').trim();
        if (!text) continue;
        const isSelf = m.isSelf === true;
        const userId = m.userId != null
          ? String(m.userId)
          : (isSelf ? (selfId != null ? String(selfId) : null) : (kind === 'private' ? String(convId) : null));
        return {
          sender: isSelf ? '小吉' : String(m.sender ?? ''),
          text: text.slice(0, 200),
          userId,
          isSelf,
          time: Number(m.time) || 0,
          source: 'local'
        };
      }
    } catch { /* 本地账本读不到就退回网关，不影响引用 */ }
    return null;
  }

  return findLocalReplyInfo;
}
