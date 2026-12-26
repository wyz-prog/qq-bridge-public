// POST /api/socialV2/mark-read —— 标已读 / 收尾（2026-12-13 从 bridge.js 的 1 万行匿名处理器里搬出来，第六刀）
//
// 为什么挑它：这是全仓「错了最像没事」的一条写端点。一次 mark_read 会同时动五样东西——
//   ① 未读水位（acknowledgeMessagesV2）
//   ② 下一次唤醒配置（confirmedBy / noActionCount / sleepUntil / infinite 兜底）
//   ③ 回执（replyReceipt，DSH 恢复补投靠它去重，否则整轮重放）
//   ④ 回合看门狗的「允许沉默」标记（allowSilent）
//   ⑤ markReadCalledKeys 集合（其它地方据此判断这一轮是否收过尾）
// 它前面还挂着三道闸：私聊「标了已读却不回」、沉睡前观察窗口、「醒来说话」。
// 三道闸里任意一道写反，表现都是「她再也不说话了」或「她已读不回」，日志干净、接口 200。
//
// 依赖全部由调用方注入，行为与搬出来之前逐字一致；注释里的日期与事故现场保留，那是当时的取舍记录。

/**
 * @param {object} deps
 * @param {()=>Promise<any>} deps.readBody
 * @param {(body:any,status?:number)=>void} deps.sendJson
 * @param {(key:string,token:string)=>boolean} deps.agentTokenOk
 * @param {(key:string)=>boolean} deps.v2SessionAllowed
 * @param {(tool:string)=>boolean} deps.v2ToolEnabled
 * @param {(key:string)=>any} deps.getSocialV2State
 * @param {(st:any,body:any,fromAgent:boolean)=>number|null} deps.requestedReadThroughSeqV2
 * @param {(key:string)=>boolean} deps.isPrivateKey
 * @param {(st:any)=>any[]} deps.unreadNewerThanReplyV2
 * @param {(wake:any)=>boolean} deps.isSleepingConfigV2
 * @param {(st:any,key:string)=>boolean} deps.preSleepWaitBlockedV2
 * @param {(key:string)=>number} deps.preSleepWaitMsV2
 * @param {(st:any,ms:number)=>number} deps.preSleepRemainingMs
 * @param {(st:any,key:string)=>string} deps.describePreSleepBlock
 * @param {(ms:number)=>string} deps.formatRemainingMs
 * @param {(st:any,allowSilent:boolean)=>string} deps.speakGateBlockV2
 * @param {(st:any,throughSeq:number|null)=>number} deps.acknowledgeMessagesV2
 * @param {(st:any,opts:object)=>void} deps.ensureWakeableV2
 * @param {Set<string>} deps.markReadCalledKeys
 * @param {(st:any)=>number} deps.readThroughSeqV2
 * @param {()=>void} deps.saveSocialV2State
 * @param {(wake:any)=>{guaranteed:boolean}} deps.computeWakeSafetyV2
 * @param {(msg:string)=>void} deps.log
 * @returns {(ctx:{req:object})=>Promise<void>}
 */
export function createMarkReadRoute(deps) {
  const {
    readBody,
    sendJson,
    agentTokenOk,
    v2SessionAllowed,
    v2ToolEnabled,
    getSocialV2State,
    requestedReadThroughSeqV2,
    isPrivateKey,
    unreadNewerThanReplyV2,
    isSleepingConfigV2,
    preSleepWaitBlockedV2,
    preSleepWaitMsV2,
    preSleepRemainingMs,
    describePreSleepBlock,
    formatRemainingMs,
    speakGateBlockV2,
    acknowledgeMessagesV2,
    ensureWakeableV2,
    markReadCalledKeys,
    readThroughSeqV2,
    saveSocialV2State,
    computeWakeSafetyV2,
    log,
  } = deps;

  return async ({ req }) => {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('markRead')) { sendJson({ ok: false, error: '工具未启用：qq_mark_read' }, 403); return; }
    const st = getSocialV2State(key);
    // 注意：不带 throughSeq 的调用会清空全部未读，这是**有意保留的兼容语义**
    // （旧 preset 与「没有水位」的收尾调用；见 acknowledgeMessagesV2 的注释与
    // test-token-economy 的 legacy 用例）。当前 preset 会明确要求带上 readThroughSeq 水位。
    const throughSeq = requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
    // ── 私聊「标了已读却不回」硬闸（2026-12-09 B 方案）────────────────────
    // 现场：私聊里模型先 qq_mark_read 推水位、回合随后零发送结束 → unread 被清空，
    // 未读积压巡检（只看 unread）再也看不见这条消息，人端就是「已读不回」，且永远不会自愈。
    // 判据：有未读到达时间晚于最后一次我方发言（确实没回），且本次水位会把它一起标读。
    // 除非显式 allowSilent=true（正式声明这条不接），否则拒绝；错误文案写死下一步动作，
    // 避免模型拿整轮上下文反复重试同一个调用。
    if (isPrivateKey(key) && body.allowSilent !== true && unreadNewerThanReplyV2(st).length) {
      const newest = unreadNewerThanReplyV2(st)[0];
      const clears = throughSeq === null || Number(newest.seq) <= throughSeq;
      if (clears) {
        log(`[reserved2] 私聊标读硬闸拦下 ${key}：seq${newest.seq} 到达晚于上次发言，未回先别标读`);
        sendJson({
          ok: false,
          needReply: true,
          pendingSeq: newest.seq,
          error: `这条私聊还没回：最新未读（seq${newest.seq}）到达时间晚于你最后一次发言。`
            + '请先用 qq_send_message 回一条（发出去之后收尾会自动放行标读）；'
            + '如果确实决定不接这条，显式传 allowSilent=true 再调 qq_mark_read。'
        }, 400);
        return;
      }
    }
    // 如果当前已经是“潜水”唤醒配置，且最近还有对话/刚被唤醒，不允许用 mark_read 直接回到潜水；
    // 必须先等够沉睡前观察窗口，避免“聊两句又去潜水”。
    if (isSleepingConfigV2(st.wakeConfig) && preSleepWaitBlockedV2(st, key)) {
      const preSleepMs = preSleepWaitMsV2(key);
      const remaining = preSleepRemainingMs(st, preSleepMs);
      const why = describePreSleepBlock(st, key);
      // 失败也要留痕：以前这里只 sendJson 不写日志，UI 上看到的一连串重试在日志里完全
      // 隐形，事后无法复盘「她到底卡在哪一步」。
      log(`[reserved2] 沉睡前观察闸门拦下 ${key} 的 mark_read：还需安静 ${formatRemainingMs(remaining)}；${why || '(原因未知)'}`);
      sendJson({
        ok: false,
        error: `还不能通过 qq_mark_read 直接回到潜水：还需等待${formatRemainingMs(remaining)}无新消息，`
          + `或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。`
          + (why ? ` ${why}` : '')
          + ' 注意：只要做过一次完整观察、观察之后你**没有再发言**，就可以直接 mark_read 收尾——群里别人继续闲聊不算拦截理由，不用反复观察。'
          + ' 另外：从你最后一句话算起已经安静满观察窗口，也可以直接收尾（别人还在聊不等于在等你）。'
          + '**观察期间有人发新消息、尤其是有人找你，就直接接话**——那是该说话的时候，别为了收尾硬忍着不吭声。',
        preSleepWaitMs: preSleepMs,
        preSleepWaitRemainingMs: remaining,
        preSleepBlockReason: why ? 'see error' : undefined
      }, 400);
      return;
    }
    // 「醒来说话」：本轮唤醒时有新消息却一句没说，不允许直接收尾沉睡。
    // 一次唤醒已经买断了一整轮上下文，醒来不出声是纯亏损。
    const speakBlock = speakGateBlockV2(st, body.allowSilent === true);
    if (speakBlock) { sendJson({ ok: false, error: speakBlock, needSpeak: true }, 400); return; }
    const markedCount = acknowledgeMessagesV2(st, throughSeq);
    st.lastActionAt = Date.now();
    st.wakeConfig.noActionCount = 0;
    // 防止“有限潜水被 timeout 唤醒后 sleepUntil 被清空、又 mark_read 收尾”导致无定时器无触发条件的静默态。
    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) {
      st.wakeConfig.infinite = true;
    }
    ensureWakeableV2(st, { key });
    st.wakeConfig.confirmedAt = Date.now();
    st.wakeConfig.confirmedBy = 'mark_read';
    // 显式 allowSilent 是「看过但决定不接」的正式声明：回合看门狗据此不强行重投。
    if (body.allowSilent === true && st.wakeTurn && typeof st.wakeTurn === 'object') {
      st.wakeTurn.silentAllowed = true;
    }
    markReadCalledKeys.add(key);
    // 2026-12-10 回执去重：回合确认读到水位后落 receipt，DSH 恢复补投时
    // 回执后无新未读的旧唤醒直接丢弃，不整轮重放（见 flushQueue 过滤）。
    st.replyReceipt = { seq: readThroughSeqV2(st), at: Date.now() };
    saveSocialV2State();
    log(`[reserved2] 控制台/工具标记 ${key} 未读已读：${markedCount} 条，已确认下一次唤醒配置`);
    // 防「收尾两步走」（2026-11-12）：实测 11-11 23:49:32 先 mark_read、19 秒后又调
    // set_wake_config 补设潜水，同一件事付了两次全量上下文（每步 8 万+ token）。
    // 光靠 preset 写「不需先 mark_read」管不住，所以把这句话贴在**工具返回值**里——
    // 模型对工具结果的注意力远高于系统提示，回来那一轮就看得见。
    sendJson({ ok: true, key, markedCount, unreadCount: st.unread.length, readThroughSeq: readThroughSeqV2(st), wakeGuaranteed: computeWakeSafetyV2(st.wakeConfig).guaranteed, wakeSafety: computeWakeSafetyV2(st.wakeConfig), wakeConfig: st.wakeConfig,
      hint: '本轮收尾已完成。要改唤醒条件就直接调 qq_set_wake_config(config=…, throughSeq=…)，它自带标已读；下次别先 mark_read 再补设——两步等于两次全量上下文。' });
  };
}