/**
 * 真睡判定（纯函数，可离线测试）。
 *
 * 背景（2026-11-27 老大）：「小吉在群聊侧累了要真的会睡觉，而不是自己不想说话
 * 还要被唤醒强行抓上来工作。」
 *
 * 桥接里本来就有两种「睡」：
 *   · 打盹：infinite=true 的无限潜水，靠 triggers（@/名字/提问/拍一拍/概率…）决定醒不醒；
 *   · 真睡：infinite=false + sleepUntil 的有限睡眠，到点才醒。
 * 但未读巡检、主动机会、外部 wake-guard 过去都不看睡没睡，于是真睡也会被叫醒。
 * 这里把「此刻是不是真睡」收敛成一个纯函数，所有唤醒入口共用同一口径。
 */

/**
 * 此刻是否处于真睡：有限睡眠且 sleepUntil 还没到。
 * infinite=true（打盹）不算真睡；active 模式更不算。
 */
export function isDeepSleep(wakeConfig, now = Date.now()) {
  const wc = wakeConfig;
  if (!wc || typeof wc !== 'object') return false;
  if (wc.mode === 'active' || wc.infinite === true) return false;
  const until = Date.parse(wc.sleepUntil);
  return Number.isFinite(until) && until > now;
}

/** 深睡期间允许破例的唤醒原因：睡到点、首次引导、管理员手动唤醒。 */
export const DEEP_SLEEP_BYPASS_REASONS = Object.freeze(['timeout', 'bootstrap', 'admin']);

/**
 * 这次唤醒要不要因为「她在真睡」而被拦下。
 *
 * @param {object} p
 * @param {object} p.wakeConfig       会话当前唤醒配置
 * @param {string} p.reason           唤醒原因（可带 :seq 或 @seq 后缀）
 * @param {boolean} [p.bootstrapSent] 首次引导必须放行，否则会话永远拿不到协议与令牌
 * @param {number} [p.now]
 * @returns {boolean} true = 这次自动唤醒应静默（不叫她）
 */
export function shouldSuppressWake({ wakeConfig, reason, bootstrapSent = true, now = Date.now() } = {}) {
  if (!bootstrapSent) return false;
  if (!isDeepSleep(wakeConfig, now)) return false;
  const base = String(reason ?? '').split(':')[0].trim().toLowerCase();
  return !DEEP_SLEEP_BYPASS_REASONS.includes(base);
}
