// 第 79 刀：把 sendMessagesV2 的「发送结果收尾」搬出。
// 原文 src/bridge.js L15012~L15048（attachIds + 37 行 return），依赖 5 个显式 + 若干局部数组。
//
// 语义：等 sendChain 收尾后决定返回什么——
//   部分失败 → 抛错并挂上已发出的那一截（sent）；
//   全被幂等闸丢 → 抛 duplicate 错，逼模型换一句；
//   全被清洗成空 → 抛 emptyAfterSanitize 错，别让她在「我以为我说了」里循环；
//   成功 → 返回数组，并把 ids / droppedRepeats 挂在数组上（enumerable:false，不污染序列化）。
export function createSendFinalizer() {
  /**
   * ids 挂在数组上而不是改造成 `[{text, id}]`：6 个调用点全都只用
   * `sent.length` / `sent.slice()` / 转手给 recordSentMessagesV2，
   * 改元素形状等于把它们全部拉进改动范围，风险远大于收益。
   * 用 defineProperty + enumerable:false：不污染 JSON 序列化与 for..of 之外的行为。
   */
  const attachIds = (arr, ids) => {
    try {
      Object.defineProperty(arr, 'ids', { value: ids, enumerable: false, configurable: true, writable: true });
    } catch { /* 冻结数组等极端情况：没挂上就退回 null，不影响发送结果 */ }
    return arr;
  };

  /**
   * @param {object} args
   * @param {Promise<any>} args.sendChain
   * @param {Array} args.sent
   * @param {Array} args.sentIds
   * @param {Array} args.failed
   * @param {{dupDropped:number, emptyDropped:number}} args.counters
   *   必须是「链跑完之后才取值」的活对象（调用侧用 getter 传），
   *   不能传数字快照——链是异步的，快照永远是 0，幂等/清洗两条回告会整条失效。
   * @param {Array} args.dupDroppedTexts
   * @param {Array} args.emptyDroppedTexts
   * @param {Array} args.messages
   */
  return function finalizeSend({ sendChain, sent, sentIds, failed, counters, dupDroppedTexts, emptyDroppedTexts, messages }) {
    return sendChain.then(() => {
      const dupDropped = counters?.dupDropped ?? 0;
      const emptyDropped = counters?.emptyDropped ?? 0;
      if (failed.length > 0) {
        const err = new Error(`QQ 发送失败 ${failed.length}/${messages.length} 条：${failed[0]?.message ?? '未知错误'}`);
        // slice() 会丢掉自定义属性，所以这里显式重挂一次，否则「部分成功」那条路径
        // 写进 recentMessages 的仍然是没有 messageId 的条目（= 白改）。
        err.sent = attachIds(sent.slice(), sentIds.slice());
        throw err;
      }
      // 全部被幂等闸丢掉了：必须让模型知道，否则它以为发成功了，下一轮接着说同一句。
      if (sent.length === 0 && dupDropped > 0) {
        const err = new Error('这条没有发出去：你刚说过一模一样的话，群里看着像复读机。换一句，或者这条不发。');
        err.duplicate = true;
        err.sent = attachIds([], []);
        throw err;
      }
      // 2026-12-11：整批都被清洗成空（只有括号动作/表情/情绪标记）——同样是「以为发了、其实没发」，
      // 下一轮她会把同一件事重新讲一次。给明确回告，别让她在"我以为我说了"里循环。
      if (sent.length === 0 && emptyDropped > 0) {
        const err = new Error(`这条没发出去：内容全是括号里的动作或表情，剥完一个字都不剩（原文：「${emptyDroppedTexts[0] ?? ''}」）。把要跟人说的话直接写出来，不用写动作。`);
        err.emptyAfterSanitize = true;
        err.sent = attachIds([], []);
        throw err;
      }
      const out = attachIds(sent, sentIds.slice());
      if (dupDroppedTexts.length) {
        try {
          Object.defineProperty(out, 'droppedRepeats', { value: dupDroppedTexts.slice(), enumerable: false, configurable: true });
        } catch { /* 挂不上就只靠日志，不影响发送结果 */ }
      }
      return out;
    });
  };
}