// 延迟标注 —— 照 dsh-world ecosystem/shared/context.js lateNote
// 消息到达比发送晚超过阈值（排队/批量/适配器掉线）时补一句，让模型能区分
// 「正在进行的对话」和「几小时前的一句在吗」，避免误判当下状态。
// 零依赖纯函数；拿不到可信 sentAt 时一律不标（fail-open，宁可少标不可错标）。

export const LATE_MS = 5 * 60_000;

/** 把毫秒说成人话：<60 分钟用分钟，否则用小时。 */
function ago(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} 分钟` : `${Math.round(min / 60)} 小时`;
}

/**
 * 返回延迟提示句；不需要标注时返回 undefined。
 * @param {string|number|undefined} sentAt 消息发送时刻（ISO 字符串或时间戳）
 * @param {number} now 当前时刻（毫秒），默认 Date.now()
 */
export function lateNote(sentAt, now = Date.now()) {
  if (sentAt === undefined || sentAt === null || sentAt === '')
    return undefined;
  const sent = typeof sentAt === 'number' ? sentAt : Date.parse(sentAt);
  if (!Number.isFinite(sent))
    return undefined;
  const late = now - sent;
  if (!Number.isFinite(late) || late < LATE_MS)
    return undefined; // 未来时间 / 未超阈值都不标
  return `这条是 ${ago(late)}前发的，不是刚刚说的。`;
}
