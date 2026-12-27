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
        // 2026-12-27 根因修复：这段文案原本带「N 次没回音、N 分钟内不追」——那是给日志看的运行细节，
        // 但 message 会经 notice/error 原样交给模型读，模型读得到就直接当内容复述出去。现场：
        // 12:48 老大的私聊里她说「这条被桥接的退避拦了——他 4 次没回音，20 分钟内不能再追」；
        // 更早的备份会话里还有同款「一小时内已经追问过一次没回音」。次数与等待时长上面那行 log 已经记，
        // 模型只需要行为指令。注意开头仍必须是「紧接着要发的这一条」：写成「这条没发出去」会让模型
        // 误读成上一句也没送达（见上一段 2026-12-23 现场）。
        const err = new Error('紧接着要发的这一条先不发（系统暂缓，等对方回来再说）。刚才已经发出去的那句不算失败，别把它再重说一遍；也别换个说法再追。这是系统提示，不要把它转述给对方。');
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