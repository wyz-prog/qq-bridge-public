// DSH 事件流（remote.mux）健康时钟：只记「最近一次连接层报错在什么时候」。
//
// 为什么要有它（2026-12-27 实物现场）：
//   DSH 的 websocket 一直 `remote.mux 出错：Unexpected server response: 503`（每 10 秒一次，已 22 小时）。
//   桥接因此收不到「她调了哪个工具」这类事件帧，turn-end 里的 turnTools / turnAnyTool 必然是空的。
//   于是 l697 那段把它们判成「零工具 + 正文像人话 → 不代发」，正文直接丢，再走纠偏重投又撞
//   /api/session/prompt 503。用户看到的就是「她不回我消息」。
//   关键区别：turnAnyTool=false 有两种含义——「她真没调工具」和「我们没看见」。
//   有了这个时钟就能分辨：回合期间报过错，就是后者。
//
// 为什么用模块级单例而不是穿 stage 装配：
//   dsh-client 实例与 turn-end 分处两条装配链，中间隔了 100 多个 deps 名；穿过去要动
//   bridge-stage-01b 那一整行 4KB 的对象字面量（每加一个键都在赌漏传）。
//   这里只有「时间戳」一个标量、只读多写少，模块级单例是零装配成本的正确选择。
//   口径同 src/emotion/emotion-core.js 的 SHARED_EMOTION_KEY：跨会话共享的只有一个事实。

let lastErrorAt = 0;
let lastErrorText = '';

/** 连接层报错时调用（remote.mux 出错 / 异常关闭）。now 可注入，便于单测。 */
export function markMuxError(text = '', now = Date.now()) {
  lastErrorAt = Number(now) || Date.now();
  lastErrorText = String(text || '').slice(0, 200);
  return lastErrorAt;
}

/** 最近一次连接层报错的时间戳；从未报错返回 0。 */
export function lastMuxErrorAt() {
  return lastErrorAt;
}

/** 最近一次报错原文（只用于日志取证）。 */
export function lastMuxErrorText() {
  return lastErrorText;
}

/**
 * 这一回合期间事件流是否瞎过。
 * turnStartAt 取回合起点；为 0（重连补发、缺 turn/start）时退回「最近 90 秒内报过错」，
 * 因为此时没有更精确的窗口可用——宁可多救一次正文，也不要再丢一条消息。
 */
export function streamBlindDuringTurn(turnStartAt = 0, now = Date.now()) {
  if (!lastErrorAt) return false;
  const since = Number(turnStartAt) || 0;
  if (since > 0) return lastErrorAt >= since;
  return now - lastErrorAt <= 90_000;
}

/** 单测用：清空状态。生产路径不调用。 */
export function resetMuxHealth() {
  lastErrorAt = 0;
  lastErrorText = '';
}
