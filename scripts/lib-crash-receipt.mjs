/**
 * 崩溃「结果未知」对账：只读快照 + 保守判定，绝不自动重投。
 *
 * 背景（2026-12-13 勘误重评）：本机真正在服役的防重复回复机制是
 *   replyReceipt（落盘 social-v2.json）+ restoredDeliveredTurns/voidedTurnSessions
 *   + isStaleWakeAfterReceipt。唯一真缺口是「消息已发出、回执落盘前崩溃」的窄窗口：
 *   重启后 replyReceipt 停在旧水位，若又有新未读，就可能被误判成「新一轮要回」→ 重复回复。
 *
 * 本模块只做两件事，都不写状态、都不发消息：
 *   - snapshotReceipts()：提取每个会话的回执水位快照（供 dsh-guard 崩溃时留痕）
 *   - judgeUnknownOutcome()：判定哪些会话存在「已收到但未回执」的结果未知窗口，交人工对账
 *
 * 红线：任何情况下 autoReplay 恒为 false。是否补投由人决定，不在这里自动执行。
 * 容错：social 对象缺字段 / null / 坏结构一律兜底为空，绝不让守护留痕因它崩溃。
 */

/** 取一个会话的入站水位：优先可信的 lastUnreadSeq，否则从 unread 里取非自己的最大 seq。 */
function inboundSeqOf(st) {
  const direct = Number(st && st.lastUnreadSeq);
  if (Number.isSafeInteger(direct) && direct > 0) return direct;
  let max = 0;
  const unread = Array.isArray(st && st.unread) ? st.unread : [];
  for (const m of unread) {
    if (!m || m.isSelf) continue;
    const seq = Number(m.seq);
    if (Number.isSafeInteger(seq) && seq > max) max = seq;
  }
  return max;
}

/** 提取回执水位快照。at 为快照时刻（毫秒），由调用方传入以保证可测。 */
export function snapshotReceipts(social, at = Date.now()) {
  const conv = social && typeof social === 'object' && social.conversations;
  const sessions = [];
  if (!conv || typeof conv !== 'object') return { at, sessions };
  for (const [key, st] of Object.entries(conv)) {
    if (!st || typeof st !== 'object') continue;
    const rp = st.replyReceipt && typeof st.replyReceipt === 'object' ? st.replyReceipt : null;
    const replySeq = rp && Number.isFinite(Number(rp.seq)) ? Number(rp.seq) : 0;
    const replyAt = rp && Number.isFinite(Number(rp.at)) ? Number(rp.at) : 0;
    const inboundSeq = inboundSeqOf(st);
    const lastIncomingAt = Number.isFinite(Number(st.lastIncomingAt)) ? Number(st.lastIncomingAt) : 0;
    sessions.push({
      key,
      replySeq,
      replyAt,
      lastIncomingAt,
      inboundSeq,
      gap: Math.max(0, inboundSeq - replySeq),
    });
  }
  return { at, sessions };
}

/**
 * 判定结果未知窗口。入参可为 social 对象，或已有的 snapshot。
 *
 * 新鲜度门槛（freshWindowMs，默认 5 分钟，对齐 dsh-guard 的 busyBefore 口径）：
 *   只有「回执时刻之后的入站活动落在崩溃前的鲜活窗口内」才算真·未知窗口。
 *   否则会把「回执机制上线前的陈年会话 reply.seq=0」或「几小时前的正常滞后」
 *   当成崩溃截断，每次崩溃刷 3 条假警报 —— 狼来了比漏报更糟，对账台一旦失信就没人看。
 *   无 lastIncomingAt/replyAt 的旧数据：保守起见不过滤（宁可多报一条给人看）。
 *
 * 返回 { at, total, flagged:[{ key, reason, gap, replySeq, inboundSeq, autoReplay:false }] }。
 */
export function judgeUnknownOutcome(input, opts = {}) {
  const at = Number.isFinite(opts.at) ? opts.at : Date.now();
  const freshWindowMs = Number.isFinite(opts.freshWindowMs) ? opts.freshWindowMs : 5 * 60_000;
  const snap = input && Array.isArray(input.sessions)
    ? input
    : snapshotReceipts(input, at);
  const flagged = [];
  for (const s of (Array.isArray(snap.sessions) ? snap.sessions : [])) {
    if (!s || typeof s !== 'object' || !s.key) continue;
    const replySeq = Number.isFinite(Number(s.replySeq)) ? Number(s.replySeq) : 0;
    const inboundSeq = Number.isFinite(Number(s.inboundSeq)) ? Number(s.inboundSeq) : 0;
    // 两种窗口都要「有入站且入站超过回执」；no-receipt(replySeq=0) 只要入站>0 也算。
    const hasGap = inboundSeq > 0 && inboundSeq > replySeq;
    if (!hasGap) continue;

    // 新鲜度过滤：有入站时刻就要求它落在「回执时刻之后、且距 now 不超过 freshWindowMs」。
    const lastIn = Number.isFinite(Number(s.lastIncomingAt)) ? Number(s.lastIncomingAt) : 0;
    const replyAt = Number.isFinite(Number(s.replyAt)) ? Number(s.replyAt) : 0;
    if (lastIn > 0) {
      const afterReceipt = replyAt > 0 ? lastIn > replyAt : true;
      const recent = (at - lastIn) <= freshWindowMs;
      if (!afterReceipt || !recent) continue; // 陈旧窗口 → 不当成崩溃截断
    }

    flagged.push({
      key: s.key,
      reason: replySeq === 0 ? 'no-receipt' : 'gap',
      gap: inboundSeq - replySeq,
      replySeq,
      inboundSeq,
      autoReplay: false,
    });
  }
  return { at: snap.at || at, total: (snap.sessions || []).length, flagged };
}
