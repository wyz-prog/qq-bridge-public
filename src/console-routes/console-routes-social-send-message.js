// 从 src/bridge.js 第 15730-16009 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / store / sendJson）从 deps 注入。
// 拆顶层函数只为压函数体量棘轮（≥100 行），判断顺序与副作用位置一字未动。

import { buildSelfSaidNudge, captureSteeredMessages } from '../repeat-guard.js';
import { parseMessages } from '../send-message-parse.js';
import { sanitizeOutgoingBubbles } from '../reply/reply-quality.js';
import { splitCjkSpacePair } from '../text/text-split.js';
import { filterOutboundDuplicates } from '../social/outbound-dup-guard.js';
import { venueOf } from '../bridge-pure-utils-misc.js';



/** 出站清洁：摘舞台提示 → 丢纯括号备注 → 同回合去重 → 条数上限。返回 { messages, error }。 */
function cleanBubbles(messages, key, cfg, hooks) {
  if (!messages.length) return { messages };
  const { pickSendMaxChars, log } = hooks;
  const bubbleCfg = cfg.socialV2?.send ?? {};
  const capRaw = Number(venueOf(key).isPrivate
    ? (bubbleCfg.maxBubblesPrivate ?? 0)
    : (bubbleCfg.maxBubblesGroup ?? 0)) || 0;
  const cap = capRaw > 0 ? Math.floor(capRaw) : 0;
  const tidy = sanitizeOutgoingBubbles(messages, { maxBubbles: cap, maxChars: pickSendMaxChars(bubbleCfg, key), merge: true });
  if (tidy.dropped || tidy.cleaned) {
    log(`[reserved2] 出站清洁 ${key}：${messages.length} 条 → ${tidy.messages.length} 条（摘括号 ${tidy.cleaned} 条，丢/并 ${tidy.dropped} 条）`);
  }
  const next = tidy.messages;
  if (!next.length) return { messages: next, error: '这段话只有动作/括号备注，没有可发给对方的内容——请直说要说的那句话' };
  return { messages: next };
}

/** 窄条件兜底：模型把两件事挤进一条（"你们聊吃的 我困了"），命中就拆两条。带引用时不拆。 */
function expandCjkPairs(messages, replyToMessageId, log) {
  if (!messages.length || replyToMessageId) return messages;
  const expanded = messages.flatMap((m) => splitCjkSpacePair(m));
  if (expanded.length <= messages.length) return messages;
  log(`[reserved2] 一句话塞两件事，已拆成 ${expanded.length} 条：${expanded.map((s) => JSON.stringify(s)).join(' / ')}`);
  return expanded;
}

/** 身份 / 模式 / 目标 / @ 解析 / 静默 / 引用格式。返回 { error } 或 { kind, id, atInfo }。 */
async function checkIdentityAndTarget(req, key, replyToMessageId, atUserId, atName, ctx) {
  const { tokenCanSendTo, v2SessionAllowed, v2ToolEnabled, currentMode, modeAllowed, cfg,
    resolveAtTargetV2, shouldBlockSilentReply, sendJson, identityTokenOk } = ctx;
  const agentToken = req.headers['x-agent-token'];
  const deny = (code, payload) => ({ error: { code, payload } });
  // 身份票 = 服务主体的长期票；会话票 = 某个聊天窗口签发的临时票。两类鉴权分开判（#111 步2）。
  const isIdentity = Boolean(agentToken) && Boolean(identityTokenOk?.(agentToken));
  if (agentToken && !tokenCanSendTo(key, agentToken)) return deny(403, { ok: false, error: 'agent token 无效' });
  if (agentToken && !v2SessionAllowed(key)) return deny(403, { ok: false, error: '目标不在当前模式允许范围内' });
  if (agentToken && !v2ToolEnabled('sendMessage')) return deny(403, { ok: false, error: '工具未启用：qq_send_message' });
  // 模式闸：会话票必须 reserved2；身份票已在 tokenCanSendTo 内过白名单 + 模式准入 + 配额，
  // 不绑某个会话的模式，豁免这条。会话票群主动发言的红线不变（仍由 tokenCanSendTo 只放 private 拦死）。
  if (currentMode !== 'reserved2' && !isIdentity) return deny(403, { ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${currentMode}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` });
  if (!agentToken) return deny(403, { ok: false, error: 'reserved2 模式发送必须携带 agent token' });
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) return deny(400, { ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' });
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
    return deny(403, { ok: false, error: '目标不在当前模式允许范围内' });
  }
  // @ 谁：atUserId（QQ 号）或 atName（群名片/昵称）二选一，解析失败直接拒发，
  // 免得她把「@ 小明」发成一条没人被点到的普通消息还以为叫到人了。
  let atInfo;
  try {
    atInfo = await resolveAtTargetV2(key, kind, id, { atUserId, atName });
  } catch (error) {
    return deny(400, { ok: false, error: error?.message ?? String(error) });
  }
  if (shouldBlockSilentReply(key)) return deny(403, { ok: false, error: '静默模式已开启，当前不允许发送' });
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== ''
    && !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
    return deny(400, { ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' });
  }
  void sendJson;
  return { kind, id, atInfo };
}

/** 条数上限 + 单条长度 + 出站净化（原地改写）。返回 { error } 或 { messages }。 */
function checkSizes(messages, sendCfg, key, hooks) {
  const { pickSendMaxChars, cleanOutbound } = hooks;
  const maxMsgs = Math.max(0, Number(sendCfg.burstMaxMessages) || 0);
  const maxChars = pickSendMaxChars(sendCfg, key);
  if (maxMsgs > 0 && messages.length > maxMsgs) {
    return { error: { code: 400, payload: { ok: false, error: `最多发送 ${maxMsgs} 条` } }, messages };
  }
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.length > maxChars) {
      // 报错必须带「这条多长」：只说上限，模型不知道差多少，实测会原样重发再撞一次（2026-11-16 截图）。
      return { error: { code: 400, payload: { ok: false, error: `单条消息不能超过 ${maxChars} 字（这条 ${msg.length} 字）：拆成两条放进 messages 数组，或精简后再发，别原样重试` } }, messages };
    }
    const cleanedMsg = cleanOutbound(key, msg);
    if (!cleanedMsg.ok) return { error: { code: 403, payload: { ok: false, error: cleanedMsg.error } }, messages };
    if (cleanedMsg.text !== msg) messages[i] = cleanedMsg.text;
  }
  return { messages };
}

/** 限频检查 + 预占额度（预占必须发生在真正发送之前，防并发绕过）。返回 { error } 或 null。 */
function reserveSendQuota(st, messages, sendCfg, now) {
  const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
  const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
  const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
  const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
  if ((maxPerMinute > 0 && recentMinute + messages.length > maxPerMinute) || (maxPerHour > 0 && recentHour + messages.length > maxPerHour)) {
    return { code: 429, payload: { ok: false, error: '发送频率超限，请稍后再试' } };
  }
  for (let i = 0; i < messages.length; i++) st.sendTimes.push(now);
  if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
  return null;
}

/** 疲惫进节奏（方案 C）：只对私聊、同一会话 10 分钟只延迟一次、硬上限 90 秒。 */
async function applyFatigueDelay(kind, key, st, peopleEmotion, now, hooks) {
  if (kind !== 'private') return;
  const { saveSocialV2State, log } = hooks;
  try {
    const snap = peopleEmotion.snapshot({ at: now });
    const load = Number(snap?.fatigueLoad) || 0;
    if (load >= 70 && now - (Number(st.drowsyDelayAt) || 0) > 10 * 60000) {
      const ms = Math.min(90000, 20000 + Math.round(((load - 70) / 30) * 70000));
      st.drowsyDelayAt = Date.now();
      saveSocialV2State();
      log(`[疲惫节奏] ${key} 负荷 ${Math.round(load)} → 先缓 ${Math.round(ms / 1000)}s 再回（累，但会应）`);
      await new Promise((r) => setTimeout(r, ms));
    }
  } catch { /* 延迟出任何问题都走正常秒回，绝不能因此不回 */ }
}

/** 引用目标解析；失败时回滚已预占的额度并返回错误。返回 { error } 或 { quotedInfo, actualReplyToMessageId }。 */
async function resolveQuote(replyToMessageId, st, kind, id, messages, now, hooks) {
  let quotedInfo = null;
  let actualReplyToMessageId = replyToMessageId;
  if (replyToMessageId === undefined || replyToMessageId === null || String(replyToMessageId).trim() === '') {
    return { quotedInfo, actualReplyToMessageId };
  }
  const { resolveReplyTargetV2, saveSocialV2State } = hooks;
  const resolved = await resolveReplyTargetV2(st, kind, id, String(replyToMessageId).trim());
  if (!resolved) {
    // 引用解析失败：回滚已预占的发送额度
    for (let i = 0; i < messages.length; i++) {
      const idx = st.sendTimes.indexOf(now);
      if (idx >= 0) st.sendTimes.splice(idx, 1);
    }
    saveSocialV2State();
    return { error: { code: 400, payload: { ok: false, error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）' } } };
  }
  quotedInfo = resolved.info;
  actualReplyToMessageId = resolved.messageId;
  return { quotedInfo, actualReplyToMessageId };
}

/** 中途插话（steer）捕获：把发送耗时期间新到的消息登记进本回合投递账本。 */
function captureSteer(st, key, steerBaseline, deps) {
  const { noteModelMessagesV2, steerStats, turnDeliveredSeqs, saveSocialV2State, log } = deps;
  // answered（社区方案）：本轮最后一条自己发言之前到达的对方消息，模型多半已回过，不再当「插话」重投。
  const lastSelfSentAt = Array.isArray(st.recentSelfSent)
    ? st.recentSelfSent.reduce((mx, it) => Math.max(mx, Number(it?.time ?? it?.ts) || 0), 0)
    : 0;
  const steered = captureSteeredMessages({ unread: st.unread, baselineSeq: steerBaseline, now: Date.now(), lastSelfSentAt });
  if (!steered) return null;
  noteModelMessagesV2(st, steered.messages);
  steerStats.captured += 1;
  steerStats.messages += steered.messages.length;
  steerStats.lastAt = Date.now();
  steerStats.lastKey = key;
  // 这两条插话既然已随 send 返回投给模型，就要登记进本回合投递账本——否则（1）二次开口闸
  // 把模型「接插话」的下一批当回旧梗拦下；（2）mark_read 推出 unread 后 seen 被清，折叠补发又当漏回。
  const delivered = turnDeliveredSeqs.get(key) || new Set();
  steered.seqs.forEach((seq) => delivered.add(seq));
  turnDeliveredSeqs.set(key, delivered);
  saveSocialV2State();
  log(`[reserved2] [steer] ${key} send 返回注入中途插话 ${steered.seqs.join(',')}：${steered.messages.map((m) => m.text.slice(0, 20)).join(' / ')}（已登记本回合投递账本，防二次开口闸/折叠补发打架）`);
  return steered;
}

/** 发送失败：按已发条数记账 + 回滚未发额度 + 出响应。 */
function handleSendFailure(error, key, messages, st, now, deps) {
  const { recordSentMessagesV2, log, saveSocialV2State, sendJson } = deps;
  if (error?.sent?.length) {
    recordSentMessagesV2(key, error.sent);
    log(`[reserved2] 工具统一发送部分成功 ${error.sent.length}/${messages.length} 条，已记录已发消息`);
  }
  // 2026-12-11：这两类「没发出去」必须回告模型（否则它以为说过了、下一轮重讲同一件事）。
  // 走 200 + ok:false 而不是 500：200 时 DSH 只当普通工具结果交给模型读，不会被外壳判成「工具面失败」。
  const notSentKind = error?.outreachHeld ? 'outreachHeld' : (error?.emptyAfterSanitize ? 'emptyAfterSanitize' : '');
  const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
  const failedCount = Math.max(0, messages.length - sentCount);
  for (let i = 0; i < failedCount; i++) {
    const idx = st.sendTimes.indexOf(now);
    if (idx >= 0) st.sendTimes.splice(idx, 1);
  }
  if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
  saveSocialV2State();
  if (notSentKind) {
    sendJson({ ok: false, key, sent: 0, failed: messages.length, notSent: true, reason: notSentKind, notice: error?.message ?? String(error), error: error?.message ?? String(error) }, 200);
    return;
  }
  sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
}

// 2026-12-27 拆：createSendMessageRoute 原 140 行超 size 闸线。入站整理、一张嘴等待、
// 成功回报三段提到模块级，依赖仍走 deps（hooks 语义不变），判断顺序与副作用位置一字未动。
/** 入站整理：解析 → 出站清洁 → 中文对拆 → 复读闸门（dryRun）。返回 { error } 或 { messages, 其余发送参数 }。 */
function prepareSendInput(body, key, deps) {
  const { cfg } = deps;
  const parsed = parseMessages(body.messages);
  const cleaned = cleanBubbles(parsed, key, cfg, deps);
  if (cleaned.error) return { error: { payload: { ok: false, error: cleaned.error }, code: 400 } };
  const replyToMessageId = body.replyToMessageId;
  let messages = expandCjkPairs(cleaned.messages, replyToMessageId, deps.log);
  const atUserId = body.atUserId ?? null;
  const atName = body.atName ?? null;
  // 二代不再按空格自动分条：字符串就是一条消息，数组模式原样使用调用方间隔。
  const gapMode = (body.gapMode === 'fixed' || body.gapMode === 'byLength') ? body.gapMode : 'auto';
  const gapMs = Number(body.gapMs);
  const gaps = Array.isArray(body.gaps) ? body.gaps.map(Number) : [];
  if (!key || !messages.length) return { error: { payload: { ok: false, error: 'key 和 messages 不能为空' }, code: 400 } };
  // 复读闸门：位置在 delay config 解析之后——那边只读数值不碰数组。
  const repeatGateV2 = deps.applyRepeatGuardV2({ key, type: 'message', messages, config: cfg, dryRun: true });
  const repeatNoticesV2 = repeatGateV2.dropped.map((d) => d.notice);
  if (repeatNoticesV2.length) deps.log(`[reserved2] [repeat] ${key} send-message 拦下 ${repeatNoticesV2.length} 句：${repeatNoticesV2.join(' / ')}`);
  messages = repeatGateV2.messages;
  if (!messages.length) return { error: { payload: { ok: false, error: repeatNoticesV2.join('\n'), repeatBlocked: true }, code: 400 } };
  return { messages, replyToMessageId, atUserId, atName, gapMode, gapMs, gaps, repeatNoticesV2 };
}

// 一张嘴（2026-12-19）：刚在别处说完，12 秒内不在另一处开口。等到窗口结束再发（不判失败）。
async function waitForSelfSpeechSlot(key, deps) {
  const elsewhere = deps.selfSpeechElsewhere?.(key);
  if (!elsewhere) return;
  const waitMs = Math.min(12000, Math.max(0, Math.round((Number(elsewhere.waitSec) || 0) * 1000)));
  deps.log(`[reserved2] [一张嘴] ${key} ${elsewhere.agoSec}s 前刚在 ${elsewhere.key} 说完 → 排队 ${Math.round(waitMs / 1000)}s 后照发（不判失败：判失败她会重说一遍）`);
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
}

/** 发成功后的记账 + 回报：副作用顺序照原实现，只把那一大坨响应对象搬出来。 */
function finishSendSuccess(s) {
  const { key, messages, sentMessages, delays, quotedInfo, atInfo, repeatNoticesV2, st, now, steerBaseline,
    deps, appendActivity, scheduleReplyCheckV2, recordSentMessagesV2 } = s;
  recordSentMessagesV2(key, sentMessages);
  st.lastAiReplyAt = now;
  st.lastActionAt = now;
  st.wakeConfig.noActionCount = 0;
  deps.saveSocialV2State();
  deps.log(`[reserved2] 工具统一发送 ${key}: 成功 ${sentMessages.length}/${messages.length} 条`);
  // 成功打点：reserved2 模式下这里是唯一能证明「这一档真的产出了回复」的地方。
  if (sentMessages.length > 0) deps.recordServeSuccessFor(key);
  // 记账：这一嘴在哪儿张的。下一次别的窗口想在 12 秒内开口，会被上面那道闸挡住。
  if (sentMessages.length > 0) deps.noteSelfSpeech?.(key);
  // 说出口就等于她这会儿站在这儿。控制台和以后的唤醒闸都读这一个文件。
  if (sentMessages.length > 0) deps.noteSelfPresence?.(key);
  appendActivity(`${key} [reserved2] 工具统一发送：成功 ${sentMessages.length}/${messages.length} 条`);
  if (sentMessages.length > 0) scheduleReplyCheckV2(key);
  // 2026-10-30：门槛 3→6。只在明显刷屏（≥6 条）时才提醒。
  const burstHint = messages.length >= 6 ? '你已经连发了 6 条以上，确认没有刷屏吗？真人很少一口气补完。' : undefined;
  const spaceWarn = deps.findCjkSpaceWarning(messages);
  const splitWarn = deps.findSplitBoundaryWarning(messages);
  // 发完立刻自检这一批有没有「同一拍换词」：模型的下一句紧接这个返回值生成。
  const selfSaidAfter = (() => {
    try {
      return buildSelfSaidNudge({ said: Array.isArray(st.recentSelfSent) ? st.recentSelfSent : [], incoming: '', now: Date.now(), windowMs: 10 * 60 * 1000 });
    } catch {
      return null;
    }
  })();
  const steered = captureSteer(st, key, steerBaseline, deps);
  return { ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length, delays, quoted: quotedInfo, ...(repeatNoticesV2.length ? { droppedRepeats: repeatNoticesV2.length, repeatNotice: repeatNoticesV2.join('\n') } : {}), ...(atInfo.atUserId ? { at: { userId: atInfo.atUserId, name: atInfo.atName } } : {}), ...(burstHint ? { hint: burstHint } : {}), ...(spaceWarn ? { warn: spaceWarn } : {}), ...(splitWarn ? { splitWarn } : {}), ...(selfSaidAfter?.repeated ? { repeatWarning: selfSaidAfter.warn } : {}), ...(sentMessages?.droppedRepeats?.length ? { droppedRepeats: sentMessages.droppedRepeats.length, droppedRepeatTexts: sentMessages.droppedRepeats, repeatNotice: `这 ${sentMessages.droppedRepeats.length} 句没有发出去：你几分钟前刚说过同样的意思（${sentMessages.droppedRepeats.join(' / ')}）。下一句必须换成新的内容或新的角度，别再换个说法说同一件事；没有新东西就这条不发。` } : {}), ...(steered ? { steeredMessages: steered.messages, steerHint: steered.text } : {}) };
}

export function createSendMessageRoute(deps) {
  const { readBody, groupBudgetSendError, sendJson, cfg, getSocialV2State, readThroughSeqV2,
    computeGapsV2, sendMessagesV2, resolveReadDelayV2, recordSentMessagesV2,
    appendActivity, scheduleReplyCheckV2 } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/send-message')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    // 群聊额度硬闸门：唤醒侧已经拦过一次，这里是同一回合内花超的兜底。只拦群聊。
    const budgetDenied = groupBudgetSendError(key);
    if (budgetDenied) { sendJson({ ok: false, error: budgetDenied }, 403); return true; }

    const prepared = prepareSendInput(body, key, deps);
    if (prepared.error) { sendJson(prepared.error.payload, prepared.error.code); return true; }
    let { messages } = prepared;
    const { replyToMessageId, atUserId, atName, gapMode, gapMs, gaps, repeatNoticesV2 } = prepared;
    if (!key || !messages.length) { sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400); return true; }

    const sendCfgBurst = cfg.socialV2?.send ?? {};
    if (sendCfgBurst.burstEnabled === false && messages.length > 1) {
      sendJson({ ok: false, error: '已禁用多条发送，请合并为一条消息' }, 403);
      return true;
    }

    // 身份票配额（2026-12-19）：撞额度时要说人话（429 + 剩多少），不能让下面的令牌闸
    // 回一句「agent token 无效」——模型看到"令牌无效"会去翻令牌，实际是她在这个地方说太多了。
    const identityHeader = req.headers['x-agent-token'];
    if (identityHeader && deps.identityTokenOk?.(identityHeader)) {
      const quota = deps.identityQuotaStatus?.(key);
      if (quota && !quota.allowed) {
        sendJson({ ok: false, error: deps.describeIdentityQuota?.(quota) ?? '这一小时说得够多了，缓一缓', retryAfterSec: quota.retryAfterSec }, 429);
        return true;
      }
    }

    const who = await checkIdentityAndTarget(req, key, replyToMessageId, atUserId, atName, deps);
    if (who.error) { sendJson(who.error.payload, who.error.code); return true; }
    const { kind, id, atInfo } = who;

    // 一张嘴（2026-12-19）：刚在别处说完，12 秒内不在另一处开口。
    // 18:18 那次群里那个她在回谜语、家里那个她也在解同一道题——不是记忆不一样，是两处同时有一张嘴。
    // 2026-12-25 改口径：不再回 409 判「位置冲突」。现场（私聊 00:46:27）她刚在群里发完就收到
    // 「发失败了…别重试，重试还是会被挡」，她把「失败」当真，连着重调 4 次、每次都换个写法，
    // 最后同一句话出现两个版本。等几秒这件事桥接自己做得来，不该退回给她去重试。
    // 现在：等到窗口结束再发（最多 12 秒，sendMessagesV2 本身就有条间 delay，同一请求内等待是常态）。
    // 现在：等到窗口结束再发（最多 12 秒）。判失败她会重说一遍，等几秒桥接自己做得来。
    await waitForSelfSpeechSlot(key, deps);

    const sendCfg = cfg.socialV2?.send ?? {};
    const sized = checkSizes(messages, sendCfg, key, deps);
    messages = sized.messages;
    if (sized.error) { sendJson(sized.error.payload, sized.error.code); return true; }

    const st = getSocialV2State(key);

    // 出门重复闸（2026-12-25）：把已经发出去的几句拼成一条再发一遍，不发。
    // 现场见 state/send-ledger.json 00:45 那三轮；根因（令牌失效→她以为没发出去→合并重发）在令牌线修，
    // 这里是兜底：只要待发文本是窗口内已发内容的复述，就不让它再出门一次。
    const dupOut = filterOutboundDuplicates(messages, st.recentSelfSent);
    if (dupOut.dropped.length) {
      deps.log(`[reserved2] [dup-out] ${key} 拦下 ${dupOut.dropped.length} 条已发内容的复述：${dupOut.dropped.map((d) => `${d.reason}「${String(d.text).slice(0, 24)}」`).join(' / ')}`);
      messages = dupOut.kept;
    }
    if (!messages.length) {
      sendJson({ ok: false, error: '这几句刚刚已经说过了（同一句，或是它们的拼接），没有新内容就不用再说一遍', duplicateBlocked: true }, 409);
      return true;
    }

    // 间隔按「真正要发的那几条」算：上面 dup-out 会删掉复述句，在它之前算会让 delays 与 messages 错位，
    // 结果是某一条的等待时间被安到下一条头上（审查 2026-12-25 指出）。
    const delays = computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg);

    // 中途插话基线：记录「这次发送开始时模型看到哪」。水位取法与 readThroughSeqV2 一致：只认已展示的。
    const steerBaseline = Math.max(readThroughSeqV2(st), 0);
    const now = Date.now();
    const throttled = reserveSendQuota(st, messages, sendCfg, now);
    if (throttled) { sendJson(throttled.payload, throttled.code); return true; }
    await applyFatigueDelay(kind, key, st, deps.peopleEmotion, now, deps);

    const quote = await resolveQuote(replyToMessageId, st, kind, id, messages, now, deps);
    if (quote.error) { sendJson(quote.error.payload, quote.error.code); return true; }
    const { quotedInfo, actualReplyToMessageId } = quote;

    try {
      const sentMessages = await sendMessagesV2(key, messages, delays, actualReplyToMessageId, atInfo.atUserId, resolveReadDelayV2(sendCfg));
      sendJson(finishSendSuccess({ key, messages, sentMessages, delays, quotedInfo, atInfo, repeatNoticesV2,
        st, now, steerBaseline, deps, appendActivity, scheduleReplyCheckV2, recordSentMessagesV2 }));
    } catch (error) {
      handleSendFailure(error, key, messages, st, now, deps);
    }
    return true;
  };
}