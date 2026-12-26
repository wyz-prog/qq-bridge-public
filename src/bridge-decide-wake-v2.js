// 整函数搬出：decideWakeV2（28 行，原 src/bridge.js L15723~L15750）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDecideWakeV2(deps) {
  const decideWake = deps.decideWake;
  const WAKE_SCENES = deps.WAKE_SCENES;
  const log = deps.log;
  const formatScoreLine = deps.formatScoreLine;
  const wakeScoreConfig = deps.wakeScoreConfig;
  const pendingTopicsFor = deps.pendingTopicsFor;
  const recordWakeScoreShadow = deps.recordWakeScoreShadow;
  const cfg = deps.cfg;

  function decideWakeV2(key, st, event, plainContent, legacyProbability, via) {
    const nowMs = Date.now();
    const senderLabel = String(event?.sender?.card || event?.sender?.nickname || String(event?.user_id ?? ''));
    // ⚠️ 字段名不一致是这套代码里最高频的静默 bug（经验库 11-04 第一条）：
    // v2 的消息条目用 `at`，v1 的用 `time`。只写一个就会永远取到 0，
    // 「同一人刷屏」这条信号静默失效且不报错，所以这里两个都认。
    const sameSenderRecent = (Array.isArray(st?.recentMessages) ? st.recentMessages : [])
      .filter((m) => m && String(m.sender ?? '') === senderLabel
        && nowMs - (Number(m.at ?? m.time ?? 0) || 0) <= 60_000).length;
    const d = decideWake({
      scene: WAKE_SCENES.IDLE_MESSAGE,
      legacyProbability,
      config: wakeScoreConfig(),
      now: nowMs,
      text: plainContent,
      isOwner: String(event?.user_id ?? event?.sender?.user_id ?? '') === String(cfg.ownerQQ ?? ''),
      sameSenderRecent,
      // 连续醒来没话可说是最强的一条"别硬插嘴"信号（阈值 3 次就扣满）
      proactiveUnanswered: Number(st?.silentWakeStreak) || 0,
      pendingTopics: pendingTopicsFor(key)
    });
    // 影子数据写独立文件，**不打 bridge.log**：群聊每条消息一行会把日志刷爆，
    // 也会破坏「一条消息只打一条日志」的既有约定。
    recordWakeScoreShadow(key, WAKE_SCENES.IDLE_MESSAGE, d, via);
    // 只有"真的改变了结论"才值得进主日志——那是排查时唯一需要看见的时刻。
    if (d.trigger !== d.legacyTrigger) log(`${formatScoreLine(WAKE_SCENES.IDLE_MESSAGE, d)} ${key} via=${via}`);
    return d;
  }

  return decideWakeV2;
}
