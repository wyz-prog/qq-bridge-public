// 整函数搬出：speakGateBlockV2（32 行，原 src/bridge.js L14719~L14750）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSpeakGateBlockV2(deps) {
  const resolveSpeakConfig = deps.resolveSpeakConfig;
  const shouldRequireSpeech = deps.shouldRequireSpeech;
  const log = deps.log;
  const speakBlockMessage = deps.speakBlockMessage;
  const saveSocialV2State = deps.saveSocialV2State;
  const cfg = deps.cfg;

  function speakGateBlockV2(st, allowedSilent) {
    const turn = st?.wakeTurn;
    if (!turn || typeof turn !== 'object') return '';
    // 现在压根没有未读可标：这一轮不存在「该说没说」的账（定时器/回执唤醒、
    // 或者消息已被别的路径处理掉了），直接放行，别拿陈年 hadUnread 拦人。
    const unreadNow = Array.isArray(st?.unread) ? st.unread.length : 0;
    if (unreadNow === 0) return '';
    // 只提醒一次。工具 schema 由 DSH 侧托管，allowSilent 不一定已经可用；
    // 若反复拦截，模型会拿整轮上下文反复重试——那比它不说话还贵。
    // 「提醒一次 + 放行」既能把行为掰过来，又保证任何情况下都不会卡死。
    if (turn.gateWarned === true) return '';
    const sc = resolveSpeakConfig(cfg);
    const w2 = cfg.socialV2?.wake ?? {};
    const blocked = shouldRequireSpeech({
      enabled: sc.enabled,
      reason: turn.reason,
      hadUnread: turn.hadUnread === true,
      sentCount: Number(turn.sent) || 0,
      allowedSilent: allowedSilent === true,
      turnAt: Number(turn.at) || 0,
      now: Date.now(),
      ttlMs: sc.ttlMs,
      // 与闸门 A 同口径：本轮已完成有效沉睡前观察且之后未发言，则不再逼它开口。
      observedAt: Number(st?.preSleepWaitObservedAt) || 0,
      observationTtlMs: Number.isFinite(Number(w2.observationTtlMs)) ? Number(w2.observationTtlMs) : 30 * 60 * 1000
    });
    if (!blocked) return '';
    turn.gateWarned = true;
    saveSocialV2State();
    log(`[reserved2] 醒来说话闸门拦下 ${turn.reason || '未知原因'}：还有 ${unreadNow} 条未读但本轮一句没说，要求先开口（本轮只拦这一次）`);
    return speakBlockMessage({ reason: turn.reason, unreadCount: unreadNow });
  }

  return speakGateBlockV2;
}
