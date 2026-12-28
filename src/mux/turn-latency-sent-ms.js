// 回合开口耗时（2026-12-26 从 mux-handle-turn-end.js 抽出）
//
// 为什么单独成函数：这段判据原来是一个内联三元
//   sentMs: sentAt ? sentAt - turnStartAt : null
// 它被判过一次「会写负数」（审查建议 75affd8）—— sentAt 取的是该 key 最后一次成功发送时间，
// 上一轮发过、本轮一个字没说时它早于 turnStartAt，直接相减得到负数写进 state/turn-latency.jsonl，
// 读账的人会误读成「消息在本回合开始前就发了」。
// 内联在 turn-end 里就没法单测（那个函数依赖二十几个注入项），所以把纯计算搬出来，
// 让「区间外的事件记 null」这条口径有一条能跑的用例守着。
//
// 口径：只有「本回合起点之后」的发送才算本回合的开口耗时；其余一律 null，绝不写负数、
// 也不把上一轮的时间戳算进来。

/**
 * @param {number|string} sentAt      该 key 最后一次成功发送的时间戳（0/空表示从未发过）
 * @param {number|string} turnStartAt 本回合起点时间戳（0/空表示不知道起点）
 * @returns {number|null} 本回合开口耗时（毫秒），不适用时为 null
 */
export function sentMsSinceTurnStart(sentAt, turnStartAt) {
  const sent = Number(sentAt) || 0;
  const start = Number(turnStartAt) || 0;
  if (start <= 0) return null;      // 起点未知：算不出区间，别瞎给数
  if (sent <= start) return null;   // 从没发过，或发在上一次（早于本回合起点）→ 不算本回合开口
  return sent - start;
}
