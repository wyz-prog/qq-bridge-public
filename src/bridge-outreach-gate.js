// 第 80 刀：把 sendMessagesV2 的「被冷落闸门」搬出。
// 原文 src/bridge.js L14904~L14931（28 行），依赖 12 个。
//
// 语义：主动找人被连续冷落时按指数退避按住，并把「没发出去」抛给上层。
// 铁律：闸门计算本身抛异常一律降级放行（绝不影响正常发消息）；但 outreachHeld 是主动按住，必须重抛。
export function createOutreachGate({
  resolveEmotionConfig,
  evaluateOutreachGate,
  emotionStore,
  log,
}) {
  /**
   * @param {object} args
   * @param {string} args.key
   * @param {Array} args.messages
   * @param {any} args.replyToMessageId
   * @param {object} args.cfg
   */
  return function checkOutreach({ key, messages, replyToMessageId, cfg }) {
    try {
      const oc = resolveEmotionConfig(cfg).outreach;
      const gate = evaluateOutreachGate(key, messages, replyToMessageId, oc, Date.now());
      if (gate.hold) {
        emotionStore.markOutreachHeld(key, cfg, Date.now());
        log("[情绪] " + key + " 主动找过 " + gate.streak + " 次没回音，退避中（" + Math.round(gate.wait / 60000) + " 分钟内不追）");
        // 2026-12-11 根因修复：以前这里 `return Promise.resolve([])` —— 整批消息被静默吞掉，
        // 调用方只看到「成功 0/N 条」且**不报错**，模型据此以为已经说过了，下一轮换个说法
        // 再把同一件事讲一遍，线上表现就是「复读」。
        // 现场（日志 12:20:02 / 12:21:37 / 12:21:42 / 12:21:52 / 12:22:19 / 12:22:36 六批全部
        // 成功 0/N，同期 [情绪] 退避日志在反复打印，且没有任何「发送失败/幂等闸拦下」记录）。
        // 社区口径（微软 Copilot Studio 重复消息：组件必须把「没发出去」告诉上层，
        // 否则上层会以为已答过并重复作答）——这里改成抛错回告模型：别再追，也别换句重说。
        // 2026-12-23 文案收口：现场 15:45-15:48 同一回合先由 qq_say 发出第一句、再调旧二代
        // qq_send_message 被本闸按住；旧文案开头「这条没发出去」被模型当成上一句也没送达，
        // 下一回合又补发一遍（用户看到两遍）。改成：被按住的是紧接着要发的这一条，明确告知
        // 刚才已发出的那句不算失败、不要重说；判据仍只看 err.outreachHeld，文案不参与判定。
        const err = new Error(`紧接着要发的这一条被退避按住了（你在主动找人，${gate.streak} 次没回音，${Math.round(gate.wait / 60000)} 分钟内不追）。刚才已经发出去的那句不算失败，别把它再重说一遍；现在别换句追，等对方回来。`);
        err.outreachHeld = true;
        err.sent = [];
        throw err;
      }
      if (gate.reason === 'initiative') emotionStore.markOutreachInitiation(key, Date.now());
    } catch (err) {
      // 2026-12-11 根因修复：以前这里不区分错误类型，把上面自己主动抛出的
      // outreachHeld（闸门按住、要求回告模型「别换句重说」）也当「异常」吞掉放行，
      // 导致退避期主动追加一条都拦不住、模型收不到「没发出去」回告而换句重说。
      // 现在：outreachHeld 是闸门主动按住，必须重新抛给上层（notSentKind 回告模型）；
      // 只有闸门计算本身抛出的真异常才按原设计降级放行，绝不影响正常发消息。
      if (err && err.outreachHeld) throw err;
      log("[情绪] 被冷落闸门异常，放行：" + String(err && err.message ? err.message : err));
    }
  };
}