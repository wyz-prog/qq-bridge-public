// 整函数搬出：staleUnreadTick（44 行，原 src/bridge.js L17369~L17412）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStaleUnreadTick(deps) {
  const isDeepSleep = deps.isDeepSleep;
  const staleUnreadWakeAt = deps.staleUnreadWakeAt;
  const acknowledgeMessagesV2 = deps.acknowledgeMessagesV2;
  const log = deps.log;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const saveSocialV2State = deps.saveSocialV2State;
  const isConversationBusyV2 = deps.isConversationBusyV2;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;
  const STALE_UNREAD_QUIET_MS = deps.STALE_UNREAD_QUIET_MS;
  const STALE_UNREAD_COOLDOWN_MS = deps.STALE_UNREAD_COOLDOWN_MS;

  function staleUnreadTick() {
    if (cfg.socialV2?.enabled === false || socialV2.paused) return;
    const now = Date.now();
    for (const [key, st] of socialV2.conversations) {
      try {
        if (!st || !Array.isArray(st.unread) || st.unread.length === 0) continue;
        // 真睡期间不补投未读：到点醒来那一轮会把积压一起处理（2026-11-27）。
        if (isDeepSleep(st.wakeConfig)) continue;
        if (!isSessionAllowedInCurrentMode(key)) continue;
        const unreadSeqs = st.unread.map((m) => Number(m?.seq) || 0).filter((n) => n > 0);
        const maxSeq = unreadSeqs.length ? Math.max(...unreadSeqs) : 0;
        const prev = staleUnreadWakeAt.get(key);
        const sameBatch = !!prev && prev.maxSeq === maxSeq;
        // 上一轮补唤醒之后 AI 确实回过话 → 这批已处理完。turn 结束安全网在
        // DSH 事件流断开 / 模型异常中断时可能没跑到，巡检这里补确认已读，
        // 让陈旧未读不再被下一轮快照重灌（防重复回 / 回旧话题）。
        if (sameBatch && maxSeq > 0 && Number(st.lastAiReplyAt) > prev.at) {
          const cleared = acknowledgeMessagesV2(st, maxSeq);
          if (cleared > 0) {
            saveSocialV2State();
            log(`[reserved2] ${key} 同批未读已回复，巡检补确认已读至 seq${maxSeq}（清 ${cleared} 条，防重复回旧话题）`);
          }
          staleUnreadWakeAt.delete(key);
          continue;
        }
        const lastActive = Math.max(
          Number(st.lastIncomingAt) || 0,
          Number(st.lastAiReplyAt) || 0,
          Number(st.wakeConfig?.lastWakeAt) || 0
        );
        if (lastActive && now - lastActive < STALE_UNREAD_QUIET_MS) continue;
        // 同批没回过话最多补 2 次：既不无限重投，也留一次重试给模型侧偶发失败。
        if (sameBatch && prev.count >= 2) continue;
        const cooledAt = Number(prev?.at) || 0;
        if (cooledAt && now - cooledAt < STALE_UNREAD_COOLDOWN_MS) continue;
        if (isConversationBusyV2(key, st)) continue;
        staleUnreadWakeAt.set(key, { at: now, maxSeq, count: sameBatch ? prev.count + 1 : 1 });
        log(`[reserved2] 未读积压兜底 ${key}：${st.unread.length} 条未读已静置 ${Math.round((now - lastActive) / 60000)} 分钟，补一次唤醒`);
        scheduleWakeV2(key, 'staleUnread');
      } catch (error) {
        log(`[reserved2] 未读积压兜底异常 ${key}: ${error?.message ?? error}`);
      }
    }
  }

  return staleUnreadTick;
}
