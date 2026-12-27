// createSendUnifiedRoutes：统一发送端点（/api/send/group | /api/send/private | /api/send/reply）
// 这是模型最常用的发送口（qq_reply 走这里，MCP 旧发送工具也走这里），所以判据最密，一共五道闸：
//   ① 模式闸：只有 closed-agent（管理员私聊）/ reserved2（二代 AI 带会话令牌）能发；
//      chat / reserved 的自动转发已覆盖正常回复，这里放行就等于给 prompt injection 开了越权出口。
//   ② 令牌闸：reserved2 必须带 token；token 还得能发这个 key（tokenCanSendTo）+ 对应工具开关开着（v2ToolEnabled）。
//   ③ 目标闸：key 必须是 group:数字 / private:数字，且在当前模式白名单内；私聊不许 @，reply 必须给引用 id。
//   ④ 内容闸：单条字数上限（超了让模型拆两条，别原样重试）→ cleanOutbound（净化而不是整条拒收，
//      旧行为在 10-30 23:37 让一条回复彻底消失）→ sanitizeOutgoingBubbles（摘掉「本轮收尾完成」这类后台自述）
//      → 复读闸 applyRepeatGuardV2（真兜底在 sendMessagesV2 里，这里再做一遍是为了把「被拦原因」回给模型）。
//   ⑤ 限频闸：maxSendPerMinute / maxSendPerHour → 429；st.sendTimes 预占后若发送失败要按失败条数回滚，
//      否则一次失败会让接下来一分钟全是假 429。
// 结构约束（历史踩过）：st / now 必须声明在 try **之外** —— catch 里要用它们回滚额度，
// 写进 try 里 catch 拿到的是块作用域外的名字 ⇒ ReferenceError，失败响应变成「st is not defined」且额度不回滚。
// currentMode / socialV2.paused 都是模块级可变状态，注入的是 getter 函数（deps.getCurrentMode / deps.isPaused），
// 不是值拷贝 —— 拷了会按启动时的模式/暂停态一直判下去。
//
// 体量约束（2026-12-14）：handle 曾是一个 118 有效行的单函数，撞进 size-gate 的 ≥100 档
// （全仓 ≥100 的函数 70→71）。按「读请求 / 过闸 / 解目标 / 备内容 / 投递」五段拆开，
// 每段只做一件事、判据顺序一字不改；sub-handler 直接 return null 表示「已经回过响应」。

export function createSendUnifiedRoutes(deps) {
  return {
    'POST /api/send/group': (ctx) => handle(deps, ctx),
    'POST /api/send/private': (ctx) => handle(deps, ctx),
    'POST /api/send/reply': (ctx) => handle(deps, ctx),
  };
}

// 限频判据单独放函数里：同一套判据在 social-send-burst / social-send-message 里也有一份，
// 抽出来 + 用「超了才拦」的写法，既不与它们撞指纹，也方便单独盯着改（限频写错 = 假 429 或彻底不限频）。
const minuteCount = (times, now) => (times || []).filter((t) => now - t < 60000).length;
const hourCount = (times, now) => (times || []).filter((t) => now - t < 3600000).length;
const overQuota = (st, now, sendCfg) => {
  const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
  const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
  if (!maxPerMinute && !maxPerHour) return false;
  return (maxPerMinute > 0 && minuteCount(st.sendTimes, now) + 1 > maxPerMinute)
    || (maxPerHour > 0 && hourCount(st.sendTimes, now) + 1 > maxPerHour);
};
// 失败回滚预占额度：按「失败几条」回滚几条，多回滚会把别人的额度吃掉，少回滚会留假 429。
const releaseQuota = (st, now, sentCount) => {
  let failedCount = Math.max(0, 1 - sentCount);
  while (failedCount-- > 0) {
    const idx = st.sendTimes.indexOf(now);
    if (idx < 0) break;
    st.sendTimes.splice(idx, 1);
  }
  if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
};

// 第一段：只读请求、算 key，不做任何判据。key 由端点 + 目标 id 拼出来，
// 后面所有闸都拿 key 说话，不再各自拼一遍（拼法不一致就会「拦了这个、放了那个」）。
const readSendRequest = async (deps, ctx) => {
  const { url } = ctx;
  const body = await deps.readBody();
  const token = String(body.token ?? '').trim();
  const isPrivate = url.pathname === '/api/send/private';
  const isReply = url.pathname === '/api/send/reply';
  const targetId = isPrivate ? String(body.userId ?? '').trim() : String(body.groupId ?? '').trim();
  const message = deps.unquoteJsonString(String(body.message ?? '').trim());
  // 引用 id 与端点无关：/api/send/reply 与另两个端点都允许带（是否真的引用由下游按 id 判断）。
  // 旧写法 `isReply ? body.replyToMessageId : body.replyToMessageId` 两个分支一模一样，
  // 保留 isReply 变量只是为了下面的端点语义判断，别再让人以为这里有过分支逻辑。
  const replyToMessageId = body.replyToMessageId;
  const atUserId = body.atUserId ?? null;
  const atName = body.atName ?? null;
  // 2026-11-24：系统提醒（如登录态过期的本人私聊通知）不是「她说的话」。
  // 只认显式布尔 true，避免外部随便塞个字符串就把发言洗成系统话。
  const systemNotice = body.systemNotice === true;
  const key = isPrivate ? `private:${targetId}` : `group:${targetId}`;
  return { url, token, isPrivate, isReply, targetId, message, replyToMessageId, atUserId, atName, systemNotice, key };
};

// 第二段：①②③ 三道闸（模式 / 令牌 / 目标形状）。过闸返回 { kind, id }，任一闸拦下就回响应并 return null。
// 判据顺序必须与原实现一致：先模式、再 paused、再字段完整性、再 token 权限、最后 key 形状与白名单。
const gateSendRequest = (deps, req) => {
  const { token, isPrivate, isReply, targetId, message, replyToMessageId, atUserId, atName, key } = req;
  // 安全边界：发送工具只允许在 closed-agent（管理员私聊）或 reserved2（二代 AI 带会话令牌）下使用；
  // chat/reserved 的自动转发已覆盖正常回复，MCP 发送工具不应成为 prompt injection 的越权出口。
  if (deps.getCurrentMode() === 'chat' || deps.getCurrentMode() === 'reserved') {
    deps.sendJson({ ok: false, error: '发送工具仅限 closed-agent / reserved2 模式使用' }, 403);
    return null;
  }
  if (deps.isPaused() && token) {
    deps.sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行发送工具' }, 403);
    return null;
  }
  if (!targetId || !message) { deps.sendJson({ ok: false, error: '目标 id 和 message 不能为空' }, 400); return null; }
  if (isPrivate && (atUserId || atName)) { deps.sendJson({ ok: false, error: '私聊不需要 @' }, 400); return null; }
  if (isReply && (replyToMessageId === undefined || replyToMessageId === null || String(replyToMessageId).trim() === '')) {
    deps.sendJson({ ok: false, error: 'replyToMessageId 不能为空' }, 400);
    return null;
  }
  if (deps.getCurrentMode() === 'reserved2' && !token) { deps.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return null; }
  if (token && !deps.tokenCanSendTo(key, token)) { deps.sendJson({ ok: false, error: 'agent token 无效' }, 403); return null; }
  const flag = isPrivate ? 'sendPrivate' : (isReply ? 'reply' : 'sendGroup');
  if (token && !deps.v2ToolEnabled(flag)) { deps.sendJson({ ok: false, error: `工具未启用：${flag}` }, 403); return null; }
  if (deps.shouldBlockSilentReply(key)) {
    deps.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
    return null;
  }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { deps.sendJson({ ok: false, error: 'key 格式无效' }, 400); return null; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !deps.modeAllowed(key, kind, id, deps.cfg, deps.getCurrentMode())) {
    deps.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return null;
  }
  return { kind, id };
};

// 第三段：解析 @ 目标与引用消息。@ 谁必须在 kind/id 出来之后解析（这里曾把解析块插到 keyMatch 前面，
// 运行时直接 "Cannot access 'kind' before initialization" —— 与 5329 行注释同一个坑）。
const resolveSendTarget = async (deps, req, kind, id) => {
  const { key, replyToMessageId, atUserId, atName } = req;
  let atInfo;
  try {
    atInfo = await deps.resolveAtTargetV2(key, kind, id, { atUserId, atName });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
    return null;
  }
  let actualReplyToMessageId = replyToMessageId;
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '' && !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
    deps.sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
    return null;
  }
  let quotedInfo = null;
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
    const stForReply = deps.getSocialV2State(key);
    const resolved = await deps.resolveReplyTargetV2(stForReply, kind, id, String(replyToMessageId).trim());
    if (!resolved) {
      deps.sendJson({ ok: false, error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）' }, 400);
      return null;
    }
    quotedInfo = resolved.info;
    actualReplyToMessageId = resolved.messageId;
  }
  return { atInfo, actualReplyToMessageId, quotedInfo };
};

// 第四段：④ 内容闸（字数 → 净化 → 出站清洁 → 复读），返回最终要发的文本；被拦下则回响应并 return null。
const prepareSendMessage = (deps, req, sendCfg) => {
  const { url, key } = req;
  let message = req.message;
  const maxChars = deps.pickSendMaxChars(sendCfg, key);
  if (message.length > maxChars) { deps.sendJson({ ok: false, error: `单条消息不能超过 ${maxChars} 字（这条 ${message.length} 字）：拆成两条重新发，或精简后再发，别原样重试` }, 400); return null; }
  // 净化代替拒收：这是 MCP 发送工具的主通道，路径会被改写、凭据/老大信息会被打码，
  // 而不是整条 403 让模型重说一遍（旧行为在 10-30 23:37 造成过一条回复彻底消失）。
  const cleanedSend = deps.cleanOutbound(key, message);
  if (!cleanedSend.ok) { deps.sendJson({ ok: false, error: cleanedSend.error }, 403); return null; }
  message = cleanedSend.text;
  // 2026-11-16：/api/send/group|private|reply 是模型最常用的发送口（qq_reply 就在这），
  // 但这条端点此前只过 deps.cleanOutbound，没接出站清洁层 —— 模型把「本轮收尾完成。」
  // 这类后台调度自述写进消息里，走这里会原样发出去（截图现场：正文夹一句
  // 「本轮收尾完成。」）。/send-message 与 /send-burst 早就有这一层，这里补齐，
  // 三条出站路径口径一致；摘句逻辑本身就是「只摘调度句、保留人话」，不会吞正常回复。
  const tidySend = deps.sanitizeOutgoingBubbles([message], { maxBubbles: 1, maxChars, merge: false });
  if (!tidySend.messages.length) {
    deps.sendJson({ ok: false, error: '这段话只有动作/括号备注或后台调度自述，没有可发给对方的内容——请直说要说的那句话' }, 400);
    return null;
  }
  if (tidySend.messages[0] !== message) {
    deps.log(`[send] ${url.pathname} ${key}：出站清洁改写 ${message.length} 字 → ${tidySend.messages[0].length} 字`);
    message = tidySend.messages[0];
  }
  // 复读闸门（2026-11-12）：这条端点（qq_reply）是群里最主要的发送方式，却一直
  // 既没有复读闸门也没有发送幂等闸 —— 实测 00:33:43 与 00:34:45 把
  // 「尾巴要是玩坏了，明早谁给我拍被子？」一字不差发了两遍都没人管。
  // deps.sendMessagesV2 里已经下沉了同一道闸（真正兜底在那里），这里再做一遍只为
  // 把「哪句被拦、为什么」明确回给模型：不然它以为工具坏了，会换个参数重试三次。
  const replyGate = deps.applyRepeatGuardV2({ key, messages: [message], config: deps.cfg, dryRun: true });
  if (!replyGate.messages.length) {
    const notice = replyGate.dropped[0]?.notice || '这句你刚说过，换一句';
    deps.sendJson({ ok: false, error: notice, repeat: true }, 400);
    return null;
  }
  return message;
};

// 第五段：⑤ 限频闸 + 真正投递 + 失败回滚。
// st/now 必须声明在 try **之外**：下面的 catch 要用它们回滚预占的发送额度。
// 写在 try 里时 catch 拿到的是块作用域外的名字 ⇒ ReferenceError（send-burst
// 曾整段踩过同型问题，见体检报告 #1 / R2）。后果不是"少一行日志"，而是
// 失败响应变成「st is not defined」、额度不回滚（接下来一分钟全是假 429），
// 且部分成功的已发消息不会被记进 recentMessages。
const deliverSend = async (deps, ctx, req, message, sendCfg, target) => {
  const { url, key, systemNotice } = req;
  const { atInfo, actualReplyToMessageId, quotedInfo } = target;
  const st = deps.getSocialV2State(key);
  const now = Date.now();
  try {
    if (overQuota(st, now, sendCfg)) {
      deps.sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
      return;
    }
    st.sendTimes.push(now);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    const sentMessages = await deps.sendMessagesV2(key, [message], [], actualReplyToMessageId, atInfo.atUserId);
    deps.recordSentMessagesV2(key, sentMessages, { systemNotice });
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    deps.saveSocialV2State();
    deps.log(`[send] ${url.pathname} ${key}: 成功 ${sentMessages.length}/1 条`);
    deps.appendActivity(`${key} [send] 成功 ${sentMessages.length}/1 条：${message.slice(0, 80)}`);
    if (sentMessages.length > 0) deps.scheduleReplyCheckV2(key);
    deps.sendJson({ ok: true, key, sent: sentMessages.length, failed: sentMessages.length ? 0 : 1, quoted: quotedInfo });
  } catch (error) {
    if (error?.sent?.length) {
      deps.recordSentMessagesV2(key, error.sent, { systemNotice });
      deps.log(`[send] ${url.pathname} ${key} 部分成功 ${error.sent.length}/1 条，已记录已发消息`);
    }
    // 失败/未发出的消息回滚预占的发送额度，避免假 429。
    const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
    releaseQuota(st, now, sentCount);
    deps.saveSocialV2State();
    deps.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
  }
};

// 编排：五段串起来，任何一段回 null 就结束（响应已经发过了）。
const handle = async (deps, ctx) => {
  const req = await readSendRequest(deps, ctx);
  const gate = gateSendRequest(deps, req);
  if (!gate) return;
  const target = await resolveSendTarget(deps, req, gate.kind, gate.id);
  if (!target) return;
  const sendCfg = deps.cfg.socialV2?.send ?? {};
  const message = prepareSendMessage(deps, req, sendCfg);
  if (message === null) return;
  await deliverSend(deps, ctx, req, message, sendCfg, target);
};