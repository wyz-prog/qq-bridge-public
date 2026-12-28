// 整函数搬出：scheduleReplyCheckV2（43 行，原 src/bridge.js L18543~L18585）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createScheduleReplyCheckV2(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const replyCheckSkipReasonV2 = deps.replyCheckSkipReasonV2;
  const sendWakePromptV2 = deps.sendWakePromptV2;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;
  const currentMode = deps.currentMode;

  function scheduleReplyCheckV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    // ── 私聊不再排「回复检查」（2026-10-30，用户要求）──────────────────────
    //
    // 老大原话：「私聊……不要聊完后再注入一次只为了观察，那样上下文用得太快」。
    // 依据：evaluateWakeTriggerV2 里 kind==='private' 无条件放行——私聊对方的**每一条**
    // 新消息都必然唤醒她。所以「自己发完话 30 秒后再醒一次看看有没有人回」是纯冗余
    // 注入：有人回 → 消息直接唤醒（replyCheck 定时器还会被 scheduleWakeV2 取消）；
    // 没人回 → 这次醒来看到的和上一轮一模一样，白烧一个完整回合的上下文。
    // 群聊保留 replyCheck：群里概率/关键词触发会漏消息，定时检查是兜底。
    // 配置 `socialV2.autoReplyCheckPrivateMs` > 0 可恢复私聊检查（用该值做延迟）。
    if (venueOf(key).isPrivate) {
      const privMs = Number(cfg.socialV2?.autoReplyCheckPrivateMs);
      if (!(Number.isFinite(privMs) && privMs > 0)) {
        log(`[reserved2] ${key} 私聊消息本身必然唤醒，跳过回复检查注入（省一次全量上下文）`);
        return;
      }
    }
    const st = getSocialV2State(key);
    // 已有真实唤醒/有限睡眠/回复检查在排队时不再重复安排，避免 AI 被连环唤醒。
    if (st.pendingWakeTimer || st.sleepTimer || st.replyCheckTimer) return;
    // 三道闸（道别 / 刚确认唤醒配置 / 刚等满静默）见 replyCheckSkipReasonV2。
    const skipReason = replyCheckSkipReasonV2(st);
    if (skipReason) {
      log(`[reserved2] ${key} ${skipReason}，不再排回复检查`);
      return;
    }
    // 私聊恢复检查时用更长的窗口（autoReplyCheckPrivateMs），群聊维持原值。
    const privMsCfg = venueOf(key).isPrivate ? Number(cfg.socialV2?.autoReplyCheckPrivateMs) : NaN;
    let delay = Math.max(1000, Number.isFinite(privMsCfg) && privMsCfg > 0 ? privMsCfg : (Number(cfg.socialV2?.autoReplyCheckMs) || 30000));
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
    const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
    if (askedQuestion) delay = Math.round(delay * 1.5);
    if (recentSelf.length >= 3) delay = Math.round(delay * 1.3);
    st.replyCheckTimer = setTimeout(() => {
      st.replyCheckTimer = null;
      void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    st.replyCheckTimer.unref?.();
    log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
  }

  return scheduleReplyCheckV2;
}
