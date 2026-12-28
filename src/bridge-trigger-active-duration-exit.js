// 整函数搬出：triggerActiveDurationExit（23 行，原 src/bridge.js L14266~L14288）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createTriggerActiveDurationExit(deps) {
  const log = deps.log;
  const cancelSocialTimers = deps.cancelSocialTimers;
  const roleHintForTurn = deps.roleHintForTurn;
  const buildActiveExitPrompt = deps.buildActiveExitPrompt;
  const scheduleSocialReply = deps.scheduleSocialReply;
  const cfg = deps.cfg;

  function triggerActiveDurationExit(key, st, now) {
    if (!st || st.phase !== 'active') return false;
    if (!venueOf(key).isGroup) return false; // 仅群聊启用，私聊不自动退场
    if (cfg.social?.activeDurationEnabled === false) return false;
    const deadline = st.activeDeadlineAt || 0;
    if (!deadline || now < deadline) return false;
    if (st.phase === 'exiting') return true;
    st.phase = 'exiting';
    st.activeExitAt = now;
    // 先取消尚未触发的旧回复/补刀定时器，避免退场期间再冒出旧发言
    cancelSocialTimers(key);
    const roleHint = roleHintForTurn(key);
    const promptText = buildActiveExitPrompt(key, roleHint);
    if (promptText) {
      scheduleSocialReply(
        key, promptText,
        Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
        Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
        '活跃超时退场',
        true
      );
    }
    log(`社交模式：${key} 活跃超过时长上限，提示 AI 收尾退场`);
    return true;
  }

  return triggerActiveDurationExit;
}
