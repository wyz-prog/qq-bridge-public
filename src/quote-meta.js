// 被引用消息的时间标记：让模型能看出「这句是什么时候说的」。
//
// 2026-12-08：现场 01:09 老大引用小吉 01:05 的一句，桥接解析回来的却是另一句
// （get_msg 对同一 id 返回了别的文本），模型据此答了错误的那句话。除了本地优先解析，
// 引用行还要带上时间——模型至少能核对「你引用的是哪一句」。
//
// ⚠️ 这里刻意用**绝对时间**（今天01:05 / 12-05 21:13），不用「3分钟前」：
// 引用行是渲染一次就存进 recentMessages 的，存下来的相对时间过几天就全错了。

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * @param {number} timeMs 被引用消息的时间戳（毫秒）；0/缺失 → 空串（不显示）
 * @param {number} [now] 当前时间，便于单测注入
 * @returns {string} 「今天01:05」「昨天23:40」「12-05 21:13」或空串
 */
export function formatQuoteWhen(timeMs, now = Date.now()) {
  const t = Number(timeMs);
  if (!Number.isFinite(t) || t <= 0) return '';
  const d = new Date(t);
  const n = new Date(Number(now));
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  if (sameDay) return `今天${hm}`;
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) {
    return `昨天${hm}`;
  }
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
}
