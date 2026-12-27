// 整函数搬出：evaluateOutreachGate（28 行，原 src/bridge.js L3788~L3815）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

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

  // 退避第一道前置：这个会话还有没有没被回的消息。
  // 以 unread 为权威事实源——入站通路不止一条（正常处理 / staleUnread 兜底 / 旁路回流 / 补投），
  // 只要有一条漏记 recordInboundAt，旧判据就会把「她在回复」当成「她凭空找话」按住。
  // 事故时间线与取证见 handoff/batches/2026-12-27-outreach-judge-unread.json。
  function hasPendingInbound(key) {
    try {
      const st = getSocialV2State(key);
      if (!st || !Array.isArray(st.unread)) return false;
      // 拍一拍/互戳不算「一句要回的话」（审查 2026-12-27 指出）：
      // 它进 unread 只为唤醒她看一眼，不是「有人在等我回」。不过滤的话，只戳不说话的人
      // 每戳一次就重开一个可发送回合，退避永远不生效——和 poke.js 里「不落 recordInboundAt」
      // 是同一条原则，两边必须一致。
      return st.unread.some((m) => m && m.kind !== 'poke');
    } catch {
      // 拿不到状态就退回原判据，绝不因注入失败而误拦或误放
      return false;
    }
  }

  function evaluateOutreachGate(key, messages, replyToMessageId, oc, now = Date.now()) {
    if (!oc || oc.enabled === false) return { hold: false, reason: 'disabled' };
    if (!venueOf(key).isPrivate) return { hold: false, reason: 'not-private' };
    if (!Array.isArray(messages) || messages.length === 0) return { hold: false, reason: 'no-messages' };
    emotionStore.tryRecoverOutreach(key, oc, now);
    const st = emotionStore.getOutreach(key, now);
    if (hasPendingInbound(key)) return { hold: false, reason: 'has-pending-inbound' };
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
