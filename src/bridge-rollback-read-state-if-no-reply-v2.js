// 整函数搬出：rollbackReadStateIfNoReplyV2（33 行，原 src/bridge.js L16686~L16718）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRollbackReadStateIfNoReplyV2(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;

  function rollbackReadStateIfNoReplyV2(key, why = '') {
    const st = getSocialV2State(key);
    const snap = st?.readSnapshot;
    if (!st || !snap) return false;
    // 快照只对本轮有效：wakeTurn.at 变了说明已是新的一轮，旧快照不能拿来回滚。
    if (Number(snap.at) !== Number(st.wakeTurn?.at)) { delete st.readSnapshot; return false; }
    const sent = Number(st.wakeTurn?.sent) || 0;
    const before = Number(snap.lastReadThroughSeq) || 0;
    const now = Number(st.lastReadThroughSeq) || 0;
    if (sent > 0 || now <= before) return false;
    const have = new Set((st.unread || []).map((m) => Number(m?.seq)));
    const restoredSeqs = [];
    for (const m of snap.unread || []) {
      const seq = Number(m?.seq);
      if (!Number.isSafeInteger(seq) || have.has(seq)) continue;
      // no-emotion-ledger: 这是把已经入站过的消息塞回未读（回复失败回滚），不是新消息。
      // 再记一次就是重复记账，会把 coldStreak 反复清零。
      st.unread.push(m);
      restoredSeqs.push(seq);
    }
    if (!restoredSeqs.length) return false;
    st.unread.sort((a, b) => (Number(a?.seq) || 0) - (Number(b?.seq) || 0));
    st.lastReadThroughSeq = before;
    st.lastUnreadSeq = Math.max(Number(st.lastUnreadSeq) || 0, Number(snap.lastUnreadSeq) || 0);
    // 这些 seq 必须重新喂给模型才算读过：清掉上一轮的 modelSeenSeqs 收据，
    // 否则 readThroughSeqV2 仍把它们算成已展示，下一次 mark_read 又能一次推过去。
    if (st.modelSeenSeqs instanceof Set) {
      for (const seq of restoredSeqs) st.modelSeenSeqs.delete(seq);
    } else if (Array.isArray(st.modelSeenSeqs)) {
      st.modelSeenSeqs = st.modelSeenSeqs.filter((seq) => !restoredSeqs.includes(Number(seq)));
    }
    saveSocialV2State();
    log(`[unread-rollback] ${key} ${why || '回合异常'}：本轮零发送却推进了读水位（${before}→${now}）→ 已回滚，退回 ${restoredSeqs.length} 条未读`);
    return true;
  }

  return rollbackReadStateIfNoReplyV2;
}
