// 回合判定：照 dsh-world ecosystem/shared/turn.js askTurn 的句级语义。
//   words 被 admitted 后，下一个 turn/end 才是答案；
//   注入的召回/历史（source!=='user'）不算人说话；
//   真人插入 cut；中断/截断判失败，绝不返回半条；同一 turn 只回一次。
// 定位：wake-score 管"开不开口"，此模块管"这句话是不是回我这条"，在其下游，不替换。

/**
 * 创建一个回合闸门。调用方把事件按顺序喂进 onEvent：
 *   { type:'user/message', id, source:'user'|'recall'|... }
 *   { type:'assistant/message', text, interrupted? }
 *   { type:'turn/end', reason:'completed'|'interrupted'|... }
 * 返回：admitted/cut/failed 状态，以及 onEvent 在关键时刻的判定对象。
 */
export function createTurnGate() {
  let admitted = false;
  let cut = false;
  let failed = false;
  let finished = false;
  let reply = '';
  let pendingWordsId = null;

  function answer() {
    if (!finished) return null;
    if (!admitted || failed || (cut && !reply.trim())) return null;
    return reply;
  }

  function onEvent(event) {
    if (finished) return null; // 同一 turn 只回一次
    const type = event?.type;

    if (type === 'user/message') {
      if (event.source === 'user') {
        if (!admitted) {
          // 第一条真人消息 = 本 turn 的 words，admit。
          admitted = true;
          pendingWordsId = event.id ?? null;
          return { admitted: true };
        }
        // admitted 之后又有真人插入 = cut，立即截断。
        cut = true;
        finished = true;
        return { cut: true, answer: answer() };
      }
      // 注入的召回/历史：不算人说话（G2）。
      return null;
    }

    if (type === 'assistant/message') {
      reply = String(event.text ?? '');
      if (event.interrupted) failed = true;
      return null;
    }

    if (type === 'turn/end') {
      finished = true;
      if (event.reason && event.reason !== 'completed') failed = true;
      return { cut, failed, answer: answer() };
    }

    return null;
  }

  return {
    onEvent,
    answer,
    get admitted() { return admitted; },
    get cut() { return cut; },
    get failed() { return failed; },
    get finished() { return finished; },
  };
}
