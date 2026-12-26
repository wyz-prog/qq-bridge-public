/**
 * 沉睡前观察闸门（纯函数，可离线测试）。
 *
 * ## 它防的是什么
 * 会话从「活跃」回到「潜水」之前，必须先证明自己不是「聊两句就装死」：
 * 要么群里安静满观察窗口，要么完整做过一次 3 分钟的观察（等待期间来了新消息、
 * 已经把它们交给 AI 看过，AI 自行判断要不要参与）。
 *
 * ## 2026-10-26 修正（热点群空转 bug）
 * 原第三条规则要求「观察完成之后**必须完全没有新消息**」才能潜水。
 * 热点群里消息每几秒一条，该条件永远凑不满，于是会话陷入
 * `mark_read → 400 → wait_for_messages → mark_read → 400 …` 的整夜空转，
 * 每轮都是一次全量上下文计费。
 *
 * 现在的语义是：**观察过、且观察之后没有再发言，就可以潜水。**
 * 观察的意义是「看过了、判断不必参与」；只有**参与（发言）**才该重置观察——
 * 旁听别人闲聊不应把自己困在醒着的状态。
 * 睡下之后新到的 @/点名/关键词仍会由独立的唤醒触发链路叫醒它，不会漏消息。
 */

/**
 * @param {object} p
 * @param {number} p.now                当前时间（毫秒）
 * @param {number} p.lastIncomingAt     最后一条入群/入私聊消息的时间，0 表示没有记录
 * @param {number} p.preSleepWaitSatisfiedAt 上一次「完整等满观察窗口」的时间
 * @param {number} p.preSleepWaitObservedAt  上一次「完整观察但期间来了新消息」的时间
 * @param {number} p.lastSentAt         最后一次**成功发言**的时间，0 表示没发过
 * @param {number} p.waitMs             观察窗口（默认 180000）
 * @param {number} p.observationTtlMs   观察的有效期（默认 30 分钟，0/负数 = 永不过期）
 * @param {boolean} p.enabled           总开关，false 时永不拦截
 * @param {boolean} p.hasExplicitEnd    会话是否已显式设定结束条件（如 sleepUntil）
 * @returns {boolean} true = 现在还不允许潜水
 */
export function isPreSleepWaitBlocked({
  now = Date.now(),
  lastIncomingAt = 0,
  preSleepWaitSatisfiedAt = 0,
  preSleepWaitObservedAt = 0,
  lastSentAt = 0,
  waitMs = 180000,
  observationTtlMs = 30 * 60 * 1000,
  enabled = true,
  hasExplicitEnd = false
} = {}) {
  if (!enabled) return false;
  if (hasExplicitEnd) return false;

  const incoming = Number(lastIncomingAt) || 0;
  const satisfied = Number(preSleepWaitSatisfiedAt) || 0;
  const observed = Number(preSleepWaitObservedAt) || 0;
  const sent = Number(lastSentAt) || 0;
  const at = Number(now) || 0;
  const win = Math.max(0, Number(waitMs) || 0);

  // 1. 已经连续安静满观察窗口：可以直接潜水。
  if (incoming && at - incoming >= win) return false;

  // 1b. 距**自己最后一次发言**已安静满观察窗口：同样放行（2026-10-30）。
  // 热点群里第 1 条永远凑不满（消息每几秒一条，at - incoming 永远 < win），
  // 而第 3 条又要求「观察之后没有再发言」——于是出现过这样的死结：
  //   观察 → 期间有人回她 → 她接话（这是对的）→ 观察作废 → 再观察 → 再作废…
  // 表现就是她被逼成「只等、不说话」，而老大要的恰恰相反：观察到有消息就继续说。
  // 这里补一条以「她自己」为锚的口径：她说完之后已经安静满观察窗口，就允许收尾。
  // 群里别人继续闲聊不算拦截理由——他们不是在等她，她也没在追着谁说。
  // 仍然守住了本闸门的本意（不许「聊两句就装死」）：必须等满整个观察窗口。
  if (sent && at - sent >= win) return false;

  // 2. 完整等过观察窗口、且之后没有新消息：放行（最干净的路径）。
  if (satisfied && (!incoming || incoming <= satisfied)) return false;

  // 3. 做过一次完整观察：只要观察之后**没有再发言**，就允许潜水——
  //    期间/之后的新消息属于「旁听」，不构成拦截理由（见文件头注释）。
  //    但观察有有效期：半小时前「看过了」不该给现在的潜水背书，过期需重新观察一次。
  if (observed && (!sent || sent <= observed)) {
    const ttl = Number(observationTtlMs);
    if (!ttl || ttl < 0 || at - observed <= ttl) return false;
  }

  return true;
}

/** 给日志/错误文案用的拦截原因，便于线上排查（不参与判定）。 */
export function preSleepBlockReason({
  now = Date.now(),
  lastIncomingAt = 0,
  preSleepWaitSatisfiedAt = 0,
  preSleepWaitObservedAt = 0,
  lastSentAt = 0,
  waitMs = 180000
} = {}) {
  const blocked = isPreSleepWaitBlocked({
    now, lastIncomingAt, preSleepWaitSatisfiedAt, preSleepWaitObservedAt, lastSentAt, waitMs
  });
  if (!blocked) return 'allowed';
  const incoming = Number(lastIncomingAt) || 0;
  const observed = Number(preSleepWaitObservedAt) || 0;
  const sent = Number(lastSentAt) || 0;
  if (observed && sent > observed) return 'spoke_after_observation';
  if (!observed) return 'never_observed';
  return 'unknown';
}

/**
 * 闸门当前处于哪种状态（供文案/日志用）。
 * 比 isPreSleepWaitBlocked 多返回两种「已经可以收尾」的口径，便于区分
 * 「因为安静够了」与「因为自己说完之后安静够了」——两者的提示话术不同。
 */
export function preSleepBlockReasonFull(p) {
  const blocked = isPreSleepWaitBlocked(p);
  if (!blocked) {
    const now = Number(p?.now) || 0;
    const win = Math.max(0, Number(p?.waitMs) || 0);
    const incoming = Number(p?.lastIncomingAt) || 0;
    const sent = Number(p?.lastSentAt) || 0;
    if (incoming && now - incoming >= win) return 'quiet_enough';
    if (sent && now - sent >= win) return 'quiet_since_own_send';
    return 'allowed';
  }
  return preSleepBlockReason(p);
}
