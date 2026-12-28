// 从 src/bridge.js 第 15728-15895 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / store / sendJson）从 deps 注入。
// 拆顶层函数只为压函数体量棘轮（≥100 行），判断顺序与副作用位置一字未动。

import { sanitizeOutgoingBubbles } from '../reply/reply-quality.js';
import { parseMessages } from '../send-message-parse.js';
import { venueOf } from '../bridge-pure-utils-misc.js';



/** 出站清洁：摘舞台提示 / 丢括号备注 / 同回合去重 / 条数硬上限。返回 { messages, error }。 */
function cleanBubbles(messages, key, cfg, hooks) {
  if (!messages.length) return { messages };
  const { pickSendMaxChars, log } = hooks;
  const bubbleCfg = cfg.socialV2?.send ?? {};
  // 2026-11-16：条数不设上限（0 / 未配置 = 不限）。真实感交给条间间隔与提示词，不再机械截断。
  const capRaw = Number(venueOf(key).isPrivate
    ? (bubbleCfg.maxBubblesPrivate ?? 0)
    : (bubbleCfg.maxBubblesGroup ?? 0)) || 0;
  const cap = capRaw > 0 ? Math.floor(capRaw) : 0;
  // merge 开关 —— 2026-11-08 收敛「分两次回」：把相邻短气泡并成一条。只在真正发送路径开。
  const tidy = sanitizeOutgoingBubbles(messages, { maxBubbles: cap, maxChars: pickSendMaxChars(bubbleCfg, key), merge: true });
  if (tidy.dropped || tidy.cleaned) {
    log(`[reserved2] 出站清洁(burst) ${key}：${messages.length} 条 → ${tidy.messages.length} 条（摘括号 ${tidy.cleaned} 条，丢/并 ${tidy.dropped} 条）`);
  }
  const next = tidy.messages;
  if (!next.length) {
    return { messages: next, error: '这段话只有动作/括号备注，没有可发给对方的内容——请直说要说的那句话' };
  }
  return { messages: next };
}

/** 复读闸门：可能把 messages 缩到 0。返回 { messages, notices }。 */
function applyRepeatGate(messages, key, cfg, hooks) {
  const { applyRepeatGuardV2, log } = hooks;
  const gate = applyRepeatGuardV2({ key, type: 'burst', messages, config: cfg, dryRun: true });
  const notices = gate.dropped.map((d) => d.notice);
  if (notices.length) log(`[reserved2] [repeat] ${key} send-burst 拦下 ${notices.length} 句：${notices.join(' / ')}`);
  return { messages: gate.messages, notices };
}

/** 身份 / 模式 / 目标 五道闸门。返回 { code, payload } 或 null。 */
function checkIdentityAndTarget(req, key, ctx) {
  const { tokenCanSendTo, v2SessionAllowed, v2ToolEnabled, currentMode, modeAllowed, shouldBlockSilentReply, cfg, identityTokenOk } = ctx;
  const agentToken = req.headers['x-agent-token'];
  const isIdentity = Boolean(agentToken) && Boolean(identityTokenOk?.(agentToken));
  if (agentToken && !tokenCanSendTo(key, agentToken)) return { code: 403, payload: { ok: false, error: 'agent token 无效' } };
  if (agentToken && !v2SessionAllowed(key)) return { code: 403, payload: { ok: false, error: '目标不在当前模式允许范围内' } };
  if (agentToken && !v2ToolEnabled('sendBurst')) return { code: 403, payload: { ok: false, error: '工具未启用：qq_send_burst' } };
  // 会话票必须 reserved2；身份票豁免（已过白名单 + 模式准入 + 配额，#111 步2）。
  if (currentMode !== 'reserved2' && !isIdentity) {
    return { code: 403, payload: { ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${currentMode}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` } };
  }
  if (!agentToken) return { code: 403, payload: { ok: false, error: 'reserved2 模式发送必须携带 agent token' } };
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) return { code: 400, payload: { ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' } };
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
    return { code: 403, payload: { ok: false, error: '目标不在当前模式允许范围内' } };
  }
  if (shouldBlockSilentReply(key)) return { code: 403, payload: { ok: false, error: '静默模式已开启，当前不允许发送' } };
  return null;
}

/** 条数与单条长度闸门 + 出站净化（原地改写）。返回 { code, payload, messages } 或 { messages }。 */
function checkSizes(messages, sendCfg, key, hooks) {
  const { pickSendMaxChars, cleanOutbound } = hooks;
  // 2026-11-16：条数不设上限。burstMaxMessages > 0 才当硬闸，0 / 未配置 = 不限。
  const maxMsgs = Math.max(0, Number(sendCfg.burstMaxMessages) || 0);
  const maxChars = pickSendMaxChars(sendCfg, key);
  if (maxMsgs > 0 && messages.length > maxMsgs) {
    return { code: 400, payload: { ok: false, error: `最多发送 ${maxMsgs} 条` }, messages };
  }
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.length > maxChars) {
      // 报错必须带「这条多长」：只说上限，模型不知道差多少，实测会原样重发再撞一次（2026-11-16 截图）。
      return { code: 400, payload: { ok: false, error: `单条消息不能超过 ${maxChars} 字（这条 ${msg.length} 字）：拆成两条放进 messages 数组，或精简后再发，别原样重试` }, messages };
    }
    // 净化代替拒收：路径改写、凭据/老大信息打码，实在处理不掉才拒（见 outbound-guard.js）。
    const cleanedMsg = cleanOutbound(key, msg);
    if (!cleanedMsg.ok) return { code: 403, payload: { ok: false, error: cleanedMsg.error }, messages };
    if (cleanedMsg.text !== msg) messages[i] = cleanedMsg.text;
  }
  return { messages };
}

/** 发送 + 失败回滚。返回 { ok, sent, error }。 */
async function deliverBurst(key, messages, sendCfg, st, notices, deps) {
  const { computeGapsV2, sendMessagesV2, resolveReadDelayV2, recordSentMessagesV2,
    saveSocialV2State, log, appendActivity, scheduleReplyCheckV2 } = deps;
  const now = Date.now();
  try {
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + messages.length > maxPerMinute) || (maxPerHour > 0 && recentHour + messages.length > maxPerHour)) {
      return { ok: false, code: 429, error: '发送频率超限，请稍后再试' };
    }
    // 先预占发送额度，避免并发绕过限频
    for (let i = 0; i < messages.length; i++) st.sendTimes.push(now);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    const delays = computeGapsV2(messages, 'auto', undefined, undefined, sendCfg);
    const sentMessages = await sendMessagesV2(key, messages, delays, undefined, null, resolveReadDelayV2(sendCfg));
    recordSentMessagesV2(key, sentMessages);
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    saveSocialV2State();
    log(`[reserved2] 工具分条发送 ${key}: 成功 ${sentMessages.length}/${messages.length} 条`);
    appendActivity(`${key} [reserved2] 工具分条发送：成功 ${sentMessages.length}/${messages.length} 条`);
    if (sentMessages.length > 0) scheduleReplyCheckV2(key);
    return { ok: true, sent: sentMessages.length, notices };
  } catch (error) {
    if (error?.sent?.length) {
      recordSentMessagesV2(key, error.sent);
      log(`[reserved2] 工具分条发送部分成功 ${error.sent.length}/${messages.length} 条，已记录已发消息`);
    }
    // 失败/未发出的消息回滚预占的发送额度，避免假 429。
    const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
    const failedCount = Math.max(0, messages.length - sentCount);
    for (let i = 0; i < failedCount; i++) {
      const idx = st.sendTimes.indexOf(now);
      if (idx >= 0) st.sendTimes.splice(idx, 1);
    }
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    saveSocialV2State();
    return { ok: false, code: 500, error: error?.message ?? String(error) };
  }
}

export function createSendBurstRoute(deps) {
  const { readBody, groupBudgetSendError, sendJson, cfg, getSocialV2State,
    pickSendMaxChars, log, cleanOutbound, findCjkSpaceWarning, findSplitBoundaryWarning } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/send-burst')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    // 群聊额度硬闸门：唤醒侧已经拦过一次，这里是同一回合内花超的兜底。只拦群聊，私聊不受影响。
    const budgetDenied = groupBudgetSendError(key);
    if (budgetDenied) { sendJson({ ok: false, error: budgetDenied }, 403); return true; }

    const parsed = parseMessages(body.messages);
    const cleaned = cleanBubbles(parsed, key, cfg, { pickSendMaxChars, log });
    if (cleaned.error) { sendJson({ ok: false, error: cleaned.error }, 400); return true; }
    let messages = cleaned.messages;

    const replyToMessageId = body.replyToMessageId;
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      sendJson({ ok: false, error: 'qq_send_burst 暂不支持引用，请使用 qq_reply' }, 400);
      return true;
    }
    if (!key || !messages.length) {
      sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400);
      return true;
    }

    const repeated = applyRepeatGate(messages, key, cfg, deps);
    messages = repeated.messages;
    if (!messages.length) {
      // 全军覆没必须显式报错，不能落进通用的 empty guard——模型看不懂，会反复换写法重试。
      sendJson({ ok: false, error: repeated.notices.join('\n'), repeatBlocked: true }, 400);
      return true;
    }

    const sendCfgBurst = cfg.socialV2?.send ?? {};
    if (sendCfgBurst.burstEnabled === false && messages.length > 1) {
      sendJson({ ok: false, error: '已禁用多条发送，请合并为一条消息' }, 403);
      return true;
    }
    const identityDenied = checkIdentityAndTarget(req, key, deps);
    if (identityDenied) { sendJson(identityDenied.payload, identityDenied.code); return true; }

    const sendCfg = cfg.socialV2?.send ?? {};
    const sized = checkSizes(messages, sendCfg, key, { pickSendMaxChars, cleanOutbound });
    messages = sized.messages;
    if (sized.code) { sendJson(sized.payload, sized.code); return true; }

    const st = getSocialV2State(key);
    const result = await deliverBurst(key, messages, sendCfg, st, repeated.notices, deps);
    if (!result.ok) { sendJson({ ok: false, error: result.error }, result.code); return true; }
    // 2026-10-30：门槛 3→6（老大要求提高一次唤醒回复量）。只在明显刷屏（≥6 条）时才提醒。
    const burstHint = messages.length >= 6 ? '你已经连发了 6 条以上，确认没有刷屏吗？真人很少一口气补完。' : undefined;
    const spaceWarn = findCjkSpaceWarning(messages);
    const splitWarn = findSplitBoundaryWarning(messages);
    sendJson({ ok: true, key, sent: result.sent, failed: messages.length - result.sent,
      ...(repeated.notices.length ? { droppedRepeats: repeated.notices.length, repeatNotice: repeated.notices.join('\n') } : {}),
      ...(burstHint ? { hint: burstHint } : {}),
      ...(spaceWarn ? { warn: spaceWarn } : {}),
      ...(splitWarn ? { splitWarn } : {}) });
    return true;
  };
}