// 事件流瞎了时的正文代发（2026-12-27 根修，从 mux-handle-turn-end.js 抽出）
//
// 现场：DSH 的 remote.mux 一直 `Unexpected server response: 503`（每 10 秒一次、连续 22 小时），
// 桥接订阅不到「她调了哪个工具」这类事件帧，于是 mux-handle-turn-end 里累积的
// turnTools / turnAnyTool 恒为空，被判「零工具 + 正文像人话 → 不代发」，正文直接丢；
// 再走纠偏重投又撞 /api/session/prompt 503。用户看到的就是「她不回我消息」。
//
// 判据的关键区别：turnAnyTool=false 有两种含义——「她真没调工具」和「我们没看见」。
// 靠 src/dsh/mux-health.js 的连接层时钟分辨：回合期间报过错，就是后者。
//
// 为什么抽成独立模块而不是留在原来那个文件里：
//   ① 原文件已 762 行，贴着 file-cap 的 800 上限；这段 40 多行塞进去直接把它顶到 809 被闸拦下。
//   ② 这段的入参全是「一句话该不该发」的判据，和回合收尾的记账/告警逻辑本就不该混在一起。
//   抽出来后原文件只留一个 10 行的调用点，cap 一并回落。
import { streamBlindDuringTurn, lastMuxErrorText } from '../dsh/mux-health.js';

const MIN_CHARS = 4;
const MAX_BUBBLES = 5;
const BUBBLE_GAP_MS = 300;

/**
 * 试一次「事件流瞎 → 正文当要说的话发出去」的抢救。
 *
 * 返回 { sent, text }：sent > 0 表示已发出去几条；sent === 0 表示条件不满足或一条都没发成。
 * 调用方只在 sent > 0 时清 emptyTurn / groupNoSend 与重投计数。
 *
 * 所有抑制条件都沿用既有判据，不新增语义：
 *   - turnVoided：本回合已作废（换本子/被撤销），不发
 *   - turnAnyTool：真看见了工具调用，走正常出站链，这里不插手
 *   - nonReplyInfo.nonReply：判成内心独白/工具回执，不发
 *   - 正文 < 4 字：没内容可发
 *   - groupNoSend：群聊沿用「不主动开口」语义，只在她本来要开口时才代发
 */
export async function tryBlindSalvage({
  key, emptyTurn, groupNoSend, turnVoided, turnAnyTool, turnStartAt, rawTurnText, nonReplyInfo,
  sendToQQ, lastSendSucceeded, sleep, splitChatBubbles, looksLikeTextToolCall,
  stripDispatchNarration, stripStageDirections, stripUnknownFaceTags,
  log, appendActivity, now = Date.now(),
}) {
  const none = { sent: 0, text: '' };
  if (!(emptyTurn || groupNoSend)) return none;
  if (turnVoided || turnAnyTool) return none;
  if (!streamBlindDuringTurn(turnStartAt, now)) return none;

  const blindRaw = String(rawTurnText || '').trim();
  if (blindRaw.length < MIN_CHARS) return none;
  if (nonReplyInfo && nonReplyInfo.nonReply) return none;

  let text = blindRaw;
  // 清洗顺序与主出站链一致：先剥调度自述，再剥舞台说明，最后剥不认识的颜文字标签。
  // 注意 stripDispatchNarration 返回的是 { text, removed, monoKind } 而不是字符串：
  //   · monoKind === 'dispatch' → 整段都是后台自述（划走/潜水/已回应过），一句人话都没有，绝不能发；
  //   · removed > 0 → 只发摘干净后的 text；
  //   · removed === 0 → 原样保留。
  // 口径照抄 mux-handle-turn-end.js 里兜底转发那段（L441-444），不自己另立一套。
  try {
    const stripped = stripDispatchNarration(text);
    if (stripped && typeof stripped === 'object') {
      if (stripped.monoKind === 'dispatch') {
        log(`[reserved2] ${key} 事件流瞎、正文整段是后台自述（摘掉 ${stripped.removed} 句后没剩人话），不发`);
        return none;
      }
      if (stripped.removed > 0 && String(stripped.text || '').trim()) text = stripped.text;
    } else if (typeof stripped === 'string' && stripped) {
      // 老签名兜底：万一上游换回字符串返回，也照样能用。
      text = stripped;
    }
  } catch { /* 用原文 */ }
  try { text = stripStageDirections(text); } catch { /* 同上 */ }
  try { text = stripUnknownFaceTags(text); } catch { /* 同上 */ }
  text = String(text || '').trim();
  if (text.length < MIN_CHARS) return none;

  // 兜住「清洗完还剩工具外壳」的情况：调用点已经先跑过 extractTextSend，
  // 走不到这里说明打捞器没认出这个格式（新格式？）。这时候发出去就是
  // 把 <tool_call>…</tool_call> 原样贴进聊天框，比不发更糟——留痕待补，交纠偏重投。
  if (typeof looksLikeTextToolCall === 'function' && looksLikeTextToolCall(text)) {
    log(`[reserved2] ${key} 事件流瞎、正文含未认出的工具外壳，不发原样文本：${text.slice(0, 80)}`);
    return none;
  }

  const bubbles = (typeof splitChatBubbles === 'function' ? splitChatBubbles(text) : null) || [text];
  let sent = 0;
  for (const bubble of bubbles.slice(0, MAX_BUBBLES)) {
    const piece = String(bubble || '').trim();
    if (!piece) continue;
    if (sent > 0) await sleep(BUBBLE_GAP_MS);
    try {
      await sendToQQ(key, piece);
      if (!lastSendSucceeded(key)) break;
      sent += 1;
    } catch (error) {
      log(`[reserved2] ${key} 事件流瞎时正文代发失败（第 ${sent + 1} 条）：${error?.message ?? error}`);
      break;
    }
  }

  if (sent > 0) {
    appendActivity(`${key} 事件流断开期间零工具，正文按「要说的话」代发 ${sent} 条（否则这句会丢）`);
    log(`[reserved2] ${key} 事件流瞎（最近报错：${lastMuxErrorText() || '未知'}）→ 零工具改判为「我们没看见」，正文代发 ${sent} 条`);
  } else {
    log(`[reserved2] ${key} 事件流瞎、正文代发一条都没发出去，交纠偏重投`);
  }
  return { sent, text };
}
