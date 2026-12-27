/**
 * 环境唤醒冷却（纯函数，可离线测试）。
 *
 * ## 为什么需要它
 * 群聊的成本结构是「唤醒即计费」：一次唤醒 = 一次全量上下文计费，
 * 之后说一句还是说五句几乎不涨价。所以真正的浪费不是话多，而是
 * **醒了却一句话不说**——实测热点群里 34 次唤醒只产出 2 条消息。
 *
 * ## 触发分级
 * - 直接找它（@ / 引用它 / 提问 / 拍一拍 / 指定成员）：秒级响应，不受冷却影响。
 * - 环境提及（关键词 / 叫了昵称 / 随机概率）：不精确，容易一小时刷上百次，
 *   按冷却窗口降频——被压掉的消息仍留在未读里，下一次真正唤醒时会一并被看到。
 *
 * ## 连续沉默则进一步降频
 * 若多次唤醒都没开口（silentStreak 递增），说明这段时间的话题与它无关，
 * 冷却时间按倍数放大（有上限），把预算留给真正找它的时候。
 */

/** 冷却上限倍数：连续沉默再多也不会超过 base × 这个系数。 */
const MAX_STREAK_MULTIPLIER = 4;

/**
 * 根据连续沉默次数算出本次环境唤醒应使用的冷却时长。
 * @param {object} p
 * @param {number} p.baseMs 基础冷却（如 180000）
 * @param {number} p.maxMs  冷却上限（如 900000），0/负数表示不设上限
 * @param {number} p.silentStreak 连续「醒了没说话」的次数
 * @returns {number} 实际冷却毫秒
 */
export function ambientCooldownMs({ baseMs = 180000, maxMs = 900000, silentStreak = 0 } = {}) {
  const base = Math.max(0, Number(baseMs) || 0);
  if (!base) return 0;
  const streak = Math.min(MAX_STREAK_MULTIPLIER - 1, Math.max(0, Math.floor(Number(silentStreak) || 0)));
  const grown = base * (1 + streak);
  const cap = Number(maxMs);
  return cap > 0 ? Math.min(grown, cap) : grown;
}

/**
 * 该不该压掉这次环境唤醒。
 * @param {object} p
 * @param {number} p.now 当前时间
 * @param {number} p.lastAmbientWakeAt 上次环境唤醒时间，0 表示没有
 * @param {number} p.cooldownMs 本次应生效的冷却
 * @returns {boolean} true = 本次不唤醒（消息留在未读）
 */
export function shouldSkipAmbientWake({ now = Date.now(), lastAmbientWakeAt = 0, cooldownMs = 0 } = {}) {
  const cd = Number(cooldownMs) || 0;
  if (cd <= 0) return false;
  const last = Number(lastAmbientWakeAt) || 0;
  if (!last) return false;
  return Number(now) - last < cd;
}

/**
 * 唤醒原因是否属于「环境提及」（可用冷却降频的那一类）。
 * 直接找它的原因（atMention / question / poke / speaker / private）永远返回 false。
 */
export function isAmbientWakeReason(reason) {
  const r = String(reason ?? '');
  if (!r) return false;
  return r.startsWith('keyword') || r === 'nameMention' || r === 'probability' || r === 'anyMessage';
}
