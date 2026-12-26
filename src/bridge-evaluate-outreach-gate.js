// 整函数搬出：evaluateOutreachGate（28 行，原 src/bridge.js L3788~L3815）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEvaluateOutreachGate(deps) {
  const outreachBackoffMs = deps.outreachBackoffMs;
  const intimacyCurrentOfV2 = deps.intimacyCurrentOfV2;
  const backoffRatioFor = deps.backoffRatioFor;
  const resolveIntimacyEmotionConfig = deps.resolveIntimacyEmotionConfig;
  const getSocialV2State = deps.getSocialV2State;
  const intimacyDetailOfV2 = deps.intimacyDetailOfV2;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey;
  const emotionStore = deps.emotionStore;
  const cfg = deps.cfg;

  function evaluateOutreachGate(key, messages, replyToMessageId, oc, now = Date.now()) {
    if (!oc || oc.enabled === false) return { hold: false, reason: 'disabled' };
    if (!String(key).startsWith('private:')) return { hold: false, reason: 'not-private' };
    if (!Array.isArray(messages) || messages.length === 0) return { hold: false, reason: 'no-messages' };
    emotionStore.tryRecoverOutreach(key, oc, now);
    const st = emotionStore.getOutreach(key, now);
    const isInitiative = !replyToMessageId && (now - Number(st.lastInboundAt || 0)) > Number(oc.initGapMs);
    if (!isInitiative) return { hold: false, reason: 'reply-or-recent-inbound' };
    let wait = outreachBackoffMs(st.coldStreak, oc);
    // 补点③（2026-11-17）：越亲近越不愿真冷掉（倍率<1），生人则无所谓（>1）。
    // 只在有 wait 时调整；用平滑分，clamp 回 [0, maxBackoffMs] 不破既有封顶。
    if (wait > 0) {
      try {
        const stTone = getSocialV2State(key);
        const score = intimacyCurrentOfV2(stTone, intimacyDetailOfV2(key, stTone).score);
        const ratio = backoffRatioFor(score, { owner: isOwnerPrivateKey(key) }, resolveIntimacyEmotionConfig(cfg));
        const maxWait = Math.max(0, Number(oc.maxBackoffMs) || 0) || wait;
        wait = Math.max(0, Math.min(maxWait, Math.round(wait * ratio)));
      } catch (err) {
        // 拿不到亲密度就沿用原退避，绝不因注入失败而放行或拦截
      }
    }
    const elapsed = now - Number(st.lastOutboundAt || 0);
    if (wait > 0 && elapsed < wait) {
      return { hold: true, reason: 'backoff', wait, streak: Number(st.coldStreak || 0) };
    }
    return { hold: false, reason: 'initiative', streak: Number(st.coldStreak || 0) };
  }

  return evaluateOutreachGate;
}
