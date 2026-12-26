// 精简批次 A-1（2026-12-10）：从 bridge.js 外移的自包含纯函数。
// 零依赖、不碰闭包状态，可独立判据：scripts/test-slim-layer1.mjs。

// 归属判定唯一入口（2026-12-10 对标社区收口）：自己发的＝isSelf，或 sender 落在
// 「我 / 小吉」两种既有存法。所有拼历史行的地方（主上下文、串门近况等）都用它，
// 别再各自写一遍判定，防「漏认小吉 / 口径漂移」。纯函数，不依赖闭包状态。
export function isMineMessage(m) {
  return !!m?.isSelf || String(m?.sender ?? '') === '我' || String(m?.sender ?? '') === '小吉';
}

// 相对时间文案（原 bridge.js 11277）：把时间戳翻成「刚刚 / X 分钟前 / X 小时前 / X 天前」。
// 纯函数，now 显式注入便于判据；无效时间统一「时间不详」，未来时间夹到「刚刚」。
export function relativeAgeText(ts, now = Date.now()) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '时间不详';
  // 一律向下取整：四舍五入会把 30 秒说成「1 分钟前」、把 90 分钟说成「2 小时前」，
  // 也就是"把时间说得比实际更久"。聊天里这直接影响模型判断"这话是不是刚说的"。
  const mins = Math.max(0, Math.floor((now - t) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}
