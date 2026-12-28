// 整函数搬出：replyCheckSkipReasonV2（33 行，原 src/bridge.js L16980~L17012）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReplyCheckSkipReasonV2(deps) {
  const EXPLICIT_END_RE = deps.EXPLICIT_END_RE;
  const REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS = deps.REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS;
  const REPLY_CHECK_SKIP_AFTER_OBSERVE_MS = deps.REPLY_CHECK_SKIP_AFTER_OBSERVE_MS;

  function replyCheckSkipReasonV2(st, now = Date.now()) {
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const lastIncomingMsg = [...recent].reverse().find((m) => m && !m.isSelf);
    const lastSelfMsg = [...recent].reverse().find((m) => m && m.isSelf);
    const textOf = (m) => String(m?.tail ?? m?.plain ?? m?.text ?? '');
    if (lastIncomingMsg && EXPLICIT_END_RE.test(textOf(lastIncomingMsg))) {
      return `对方最后一句是收尾（「${textOf(lastIncomingMsg).slice(0, 12)}」），这轮已经结束`;
    }
    if (lastSelfMsg && EXPLICIT_END_RE.test(textOf(lastSelfMsg))) {
      return `自己最后一句是收尾（「${textOf(lastSelfMsg).slice(0, 12)}」），别再叫起来重新打招呼`;
    }
    const confirmedAt = Number(st?.wakeConfig?.confirmedAt) || 0;
    if (confirmedAt && now - confirmedAt < REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS) {
      return `${Math.round((now - confirmedAt) / 1000)}s 前刚确认过下一次唤醒配置（已安排沉睡）`;
    }
    // ── 已经等过一轮静默，就别再让她醒一次重等（2026-10-29）─────────────────
    //
    // 实测形态：她在一轮里发完话 → 按提示做沉睡前观察（等满 preSleepWaitMs，没人说话，
    // 落 preSleepWaitSatisfiedAt）→ 又补一句收尾话 → 这句触发本函数排出 30~59s 后的
    // 「回复检查」→ 回合结束后醒来 → 提示词要求她**再等 45s 观察** → 还是没人 → 才沉睡。
    // 也就是同一段静默被等了两遍，中间白烧一个完整回合。
    //
    // 只有「她最后一句是问句/求回应」这种明确等她开口的情形，才值得再醒一次看答案。
    const observedSatisfiedAt = Number(st?.preSleepWaitSatisfiedAt) || 0;
    if (observedSatisfiedAt && now - observedSatisfiedAt < REPLY_CHECK_SKIP_AFTER_OBSERVE_MS) {
      const lastSelfText = textOf(lastSelfMsg);
      const stillAsksBack = /[?？]|吗|呢|怎么|为什么|有没有|能不能|要不要|好不好|你说/.test(lastSelfText);
      if (!stillAsksBack) {
        return `本回合已确认静默（${Math.round((now - observedSatisfiedAt) / 1000)}s 前等满观察窗口，最后一句不问人）`;
      }
    }
    return null;
  }

  return replyCheckSkipReasonV2;
}
