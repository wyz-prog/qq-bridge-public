// 整函数搬出：tryFollowUp（64 行，原 src/bridge.js L18233~L18296）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTryFollowUp(deps) {
  const buildFollowupPlan = deps.buildFollowupPlan;
  const recordFollowUpShadow = deps.recordFollowUpShadow;
  const log = deps.log;
  const buildFollowUpPrompt = deps.buildFollowUpPrompt;
  const followupConfig = deps.followupConfig;
  const pendingTopicsFor = deps.pendingTopicsFor;
  const enterActive = deps.enterActive;
  const scheduleSocialReply = deps.scheduleSocialReply;
  const cfg = deps.cfg;

  function tryFollowUp(key, st, now) {
    try {
      const fcfg = followupConfig();
      if (fcfg.enabled === false) return;
      // 只在"已经聊完、安静下来"的会话上做：群聊里她正在活跃就不打扰
      if (st?.phase === 'active') return;
      const lastInteractionAt = Math.max(
        Number(st?.lastIncomingAt) || 0,
        Number(st?.lastAiReplyAt) || 0,
        Number(st?.lastActionAt) || 0
      );
      const plan = buildFollowupPlan({
        now,
        lastInteractionAt,
        pendingTopics: pendingTopicsFor(key),
        state: {
          wakeConfig: st?.wakeConfig,
          mute: !!st?.mute,
          lastProactiveAt: st?.lastProactiveAt,
          proactiveUnanswered: st?.proactiveUnanswered
        },
        config: fcfg
      });
      if (!plan.shouldFollowUp) return;

      // 冷却：同一个会话不连着回访（上次回访时间记在 st 上，重启后靠 lastAiReplyAt 兜）
      const sinceLast = now - (Number(st?.lastFollowUpAt) || 0);
      if (st?.lastFollowUpAt && sinceLast < Number(fcfg.cooldownMs ?? 6 * 3600000)) return;

      const topicText = String(plan.bestTopic?.topic ?? '');
      const record = {
        t: new Date(now).toISOString(),
        key,
        mode: String(fcfg.mode ?? 'shadow'),
        viable: !!plan.viable,
        urgency: plan.urgency ?? 0,
        quietMs: plan.quietMs ?? 0,
        topic: topicText.slice(0, 60),
        reason: plan.reason ?? ''
      };
      recordFollowUpShadow(record);
      if (!plan.viable) return;

      if (String(fcfg.mode ?? 'shadow') !== 'live') {
        log(`[回访] ${key} 影子：本可以回去问「${topicText.slice(0, 16)}」（${plan.reason}）`);
        return;
      }

      st.lastFollowUpAt = now;
      st.lastProactiveAt = now;
      st.proactiveAwaitingSince = now; // 没人接就记一次，连续 3 次自动停
      enterActive(key);
      scheduleSocialReply(
        key,
        buildFollowUpPrompt(key, topicText),
        Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
        Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
        '对话后回访'
      );
      log(`[回访] ${key} 真开口（顺着「${topicText.slice(0, 16)}」，安静 ${Math.round((plan.quietMs ?? 0) / 60000)} 分钟）`);
    } catch (error) {
      log(`[回访] 判定异常（已忽略，不影响主流程）：${error?.message ?? error}`);
    }
  }

  return tryFollowUp;
}
