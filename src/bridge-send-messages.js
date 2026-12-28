// 第 81 刀：把 sendMessagesV2 整个函数（104 行）从 src/bridge.js 搬出。
// 原位置 L14889~L14992。函数体逐字保留（含全部历史注释），只做两处接线：
//   · sendChain 由外层共享队列改为 getSendChain()/setSendChain() 存取 —— 它必须写回外层，
//     否则文本/语音/图片/文件四条发送路径不再共用一个串行队列，真人顺序会被打乱。
//   · 收尾仍交给 createSendFinalizer，失败/幂等/清洗三态口径不变。
export function createSendMessagesV2(deps) {
  const {
    cfg,
    captureSendGuard,
    sanitizeOutgoingText,
    consumeAppraisalTag,
    recentSendLedger,
    isDuplicateSend,
    appendActivity,
    saveSendLedgerSoon,
    onebotSend,
    sleep,
    log,
    finalizeSend,
    checkOutreach,
    applyRepeatGuardV2,
    getSendChain,
    setSendChain,
  } = deps;

  function sendMessagesV2(key, messages, delays, replyToMessageId, atUserId = null, leadDelayMs = 0) {
    // ── 复读闸门下沉（2026-11-12）────────────────────────────────────────────
    // 以前这道闸只挂在 /api/socialV2/send 与 /send-burst 两个端点上，而群里最常用的
    // qq_reply（/api/send/reply）、qq_send_group、qq_send_private 走的正是本函数。
    // 实测（state/social-v2.json）：
    //   00:32:52 与 00:35:44  「偷笑表情我也存进表情库了，下次直接发」一字不差
    //   00:33:43 与 00:34:45  「尾巴要是玩坏了，明早谁给我拍被子？」一字不差
    // 两次都没被任何闸门看见。放在这里＝所有 V2 发送路径共用一道闸。
    const repeatGate = applyRepeatGuardV2({ key, messages: Array.isArray(messages) ? messages : [], config: cfg });
    messages = repeatGate.messages;
    let sendChain = getSendChain();
    if (!messages.length) return Promise.resolve([]);
    // 被冷落闸门（机制层，不碰人设）——「两不误」的行为那一半：
    //   · 判定集中在 evaluateOutreachGate（真实源码可被端到端回放直接驱动）。
    //   · 指数退避：第 n 次没回 → 下次主动发起前先等 base*2^(n-1)，钳在 maxBackoffMs；
    //     第一次没回就收敛，但永不彻底封死；对方任何入站消息立刻清零并回暖。
    //   · 只拦私聊、只拦「主动发起」（无 replyTo 且距上次入站超过 initGapMs）；
    //     回复 NEVER 被拦。群聊不拦。冷却窗口内只跳过、不累加计数。
    // 任何异常一律降级放行，绝不影响正常发消息。
    checkOutreach({ key, messages, replyToMessageId, cfg });
    const assertSendAllowed = captureSendGuard(key);
    const [kind, id] = key.split(':');
    const sent = [];
    // 与 sent 平行：第 i 个成功发出的消息对应的平台 message_id（取不到时为 null）。
    // 2026-11-22：见下方 onebotSend 调用处注释 —— 本地入账要靠它才能和 history 回显对上。
    const sentIds = [];
    const failed = [];
    // 首发延迟：把「读到消息后想一想」放在第一条真正发出之前（上限 15 秒，防配置写错卡死）
    const lead = Math.max(0, Math.min(15000, Number(leadDelayMs) || 0));
    if (lead > 0 && Array.isArray(messages) && messages.length > 0) sendChain = sendChain.then(() => sleep(lead));
    // 发送幂等（2026-11-12）：与 sendToQQ 共用同一个 recentSendLedger。
    // 以前账本只有 sendToQQ 在写，qq_reply 发的消息它根本看不见，于是「同一句话
    // 90 秒内只发一次」这条规则在群聊主力通道上从来没生效过。
    const dupWindowMs = Math.max(10000, Number(cfg.socialV2?.send?.dupWindowMs) || 90000);
    let dupDropped = 0;
    // 2026-12-11 根因修复：清洗后为空（整条只有「（眨眨眼）」这类舞台提示）以前是
    // `if (!msg) return;` —— 一样是静默丢弃，调用方只记「成功 0/N」，模型收不到任何回告。
    // 现在单独计量：日志留原文前缀，全空时抛错，让模型知道这句话没落地。
    let emptyDropped = 0;
    const emptyDroppedTexts = [];
    // 2026-12-11：部分被拦时模型收不到任何回告（只有「整批全被丢」才抛错）。
    // 社区口径（Agent Patterns Catalog / 微软 Copilot Studio）：重复必须让生成端知道并自我纠正，
    // 静默吞掉只会让它下一轮接着说同一句。这里把被丢的原话带回去，随 tool 返回告知模型。
    const dupDroppedTexts = [];
    for (let i = 0; i < messages.length; i++) {
      // 情绪自评（2026-11-27）：二代通道的原文也要先收口，标记绝不能发出去。
      // 出站清洗（2026-11-28）：收口后再剥 Markdown/舞台提示——顺序不能反，
      // 先剥会把带标记的原文改写掉，情绪记录就读不到了。清洗逻辑见 src/outgoing-text.mjs。
      const msg = sanitizeOutgoingText(consumeAppraisalTag(key, messages[i]));
      const useReply = i === 0 ? replyToMessageId : null;
      const useAt = i === 0 ? atUserId : null;
      sendChain = sendChain
        .then(async () => {
          // 清洗后为空（整条内容只有「（眨眨眼）」这类舞台提示）就别发，
          // 否则对方会收到一个空消息气泡。
          if (!msg) {
            emptyDropped += 1;
            const rawText = String(messages[i] ?? '');
            emptyDroppedTexts.push(rawText.slice(0, 40));
            log(`[reserved2] 清洗后为空，未发 ${key}（原文：「${rawText.slice(0, 40)}」）`);
            return;
          }
          assertSendAllowed();
          // 2026-11-23：同上，账本传全量（记账侧已 slice(-50) 限长），判窗交给 isDuplicateSend。
          const ledger = recentSendLedger.get(key) ?? [];
          if (isDuplicateSend(ledger, msg, Date.now(), dupWindowMs)) {
            dupDropped += 1;
            dupDroppedTexts.push(String(msg).slice(0, 30));
            log(`[reserved2] 发送幂等闸拦下 ${key}（V2 通道）：「${String(msg).slice(0, 30)}」（近期已发过同句：≥12 字长句看 90 分钟，短句看 ${Math.round(dupWindowMs / 1000)}s，未再发）`);
            appendActivity(`${key} [reserved2] 发送幂等闸拦下 1 句重复文本（未发出）`);
            return;
          }
          // 2026-12-27：账本写入推迟到发送成功之后（见下方 sent.push 处）。
          // 原写法在 await 之前就落账，于是发送失败时账本里已经记着「这条发过了」——
          // 之后任何重试都会被上面的幂等闸拦成「近期已发过同句」，永远发不出去。
          // 实测链路：发送失败 → 只 log 一行 → 账本已占位 → 人等到的是一个进程已经放弃的答案。
          // 2026-11-22：接住发送返回的 message_id（OneBot v11 `send_private_msg` /
          // `send_group_msg` 的响应 `data.message_id`，SnowLuma 给的是 4 字节哈希）。
          // 为什么必须接：以前这里 `await` 完就把返回值丢了，`sent` 只存文本字符串，
          // 于是本地入账的 recentMessages 条目**没有 messageId**；而补历史时
          // `catchUpLostHistory` 的 existingIds 只认 messageId —— 这条路径天生去不了重。
          // 后果：她发出去的话在掉线重连后被 history 原样回显一遍，库里变成两条
          // （本地那条 sender='我'、回显那条 sender='小吉'），上下文里同一句出现两次。
          // 实测证据：2026-11-22 拉 get_group_msg_history 与入站事件比对，
          // 同一条消息的 message_id 完全一致（1030233513 / -446019075 两处都对得上），
          // 且 get_msg 能用该 id 取回原消息 —— 三处同一套命名空间，id 可以直接用来去重。
          const sentData = await onebotSend(kind, id, msg, useReply, useAt);
          const platformId = sentData?.message_id ?? sentData?.messageId ?? null;
          sent.push(msg);
          // 与 sent 平行存放，只记成功发出的那条，避免失败的消息占位错位。
          sentIds.push(platformId == null ? null : String(platformId));
          // 2026-12-27：账本只在真发成功后才记（与上方删除的写入点配套）。
          // 失败时不占位，重试才不会被幂等闸当成「已发过同句」而永久拦下。
          // 重新 get 而不是复用发送前的 ledger 快照：链上可能已有别的气泡写过。
          recentSendLedger.set(key, [...(recentSendLedger.get(key) ?? []), { text: msg, ts: Date.now(), time: Date.now() }].slice(-50));
          saveSendLedgerSoon();
        })
        .catch((error) => {
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          failed.push(error);
        });
      if (i < delays.length) {
        const d = delays[i];
        sendChain = sendChain.then(() => sleep(d));
      }
    }
    // 把 ids 挂在数组上而不是改造成 `[{text, id}]`：6 个调用点全都只用
    // `sent.length` / `sent.slice()` / 转手给 recordSentMessagesV2，
    // 改元素形状等于把它们全部拉进改动范围，风险远大于收益。
    // 用 defineProperty + enumerable:false：不污染 JSON 序列化与 for..of 之外的行为。
    setSendChain(sendChain);
    return finalizeSend({
      sendChain, sent, sentIds, failed, dupDroppedTexts, emptyDroppedTexts, messages,
      // 两个计数必须活取值：sendChain 是异步的，传数字快照会在链跑完前就被读成 0。
      counters: { get dupDropped() { return dupDropped; }, get emptyDropped() { return emptyDropped; } },
    });
  }

  return sendMessagesV2;
}
