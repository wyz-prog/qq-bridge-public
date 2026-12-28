// 从 src/bridge.js 第 16973-17328 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成），
// 随后按「入口 / 计时 / 闸门 / 两个等待循环 / 沉睡前记账 / 取数 / 组包」拆成顶层函数，
// 唯一目的是让每个函数有效行回到 100 以下（函数体量棘轮会统计嵌套函数，所以必须提到模块顶层）。
//
// 语义逐字未改。唯一的结构调整：`res` 从 deps 移到 handler 第三参数——它不是依赖，
// 是这次请求自己的响应对象，多个请求共享一份是错的。

import { buildSelfSaidNudge } from '../repeat-guard.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import { venueOf } from '../bridge-pure-utils-misc.js';

// 模型侧 prompt cache 空闲寿命实测 5 分钟：单次等待不许跨过这条线，
// 要等更久就分多次（返回即产生一次请求，仍在缓存窗口内，按缓存价计费）。
const CACHE_SAFE_WAIT_MS = 240000;

// 入口校验：key 必填，purpose 只认 messages / reply。返回 null 表示已经回过 400。
function readWaitInput(body, sendJson) {
  const key = String(body.key ?? '').trim();
  if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return null; }
  if (body.purpose !== undefined && !['messages', 'reply'].includes(body.purpose)) {
    sendJson({ ok: false, error: 'purpose 必须是 messages（等后续消息）或 reply（回复前短静默）' }, 400);
    return null;
  }
  return { key, replyWait: body.purpose === 'reply' };
}

// 三道令牌边界 + 工具开关 + 暂停态。返回 null 表示放行；否则是要直接吐的响应。
// 等待本质是「读新消息」，与只读同一口径：合法活跃令牌 + 目标在白名单 + 目标在当前模式准入范围。
// 2026-11-05 修「群 key 令牌能读不能等」时定的，不放宽任何跨会话能力边界。
function handleWaitGates(req, key, d) {
  const token = req.headers['x-agent-token'];
  if (token && !d.tokenCanReadSession(key, token)) return { status: 403, body: { ok: false, error: 'agent token 无效' } };
  if (token && !d.v2SessionAllowed(key)) return { status: 403, body: { ok: false, error: '目标不在当前模式允许范围内' } };
  if (token && !d.v2ToolEnabled('waitMessages')) return { status: 403, body: { ok: false, error: '工具未启用：qq_wait_for_messages' } };
  if (d.socialV2.paused) {
    const st = d.getSocialV2State(key);
    return {
      status: 200,
      body: { ok: true, key, paused: true, arrived: false, timeout: false, waitedMs: 0, newMessages: [], readThroughSeq: d.readThroughSeqV2(st), unreadCount: st.unread.length },
    };
  }
  return null;
}

// 超时预算与单次上限。waitCapped 要原样带回给模型，否则它会以为「等了 600 秒还没满」反复重试。
function resolveWaitTiming(body, waitCfg) {
  const minNew = Math.max(1, Math.round(Number(body.minNewMessages) || 1));
  const defaultMs = Number(waitCfg.defaultMs) || 30000;
  const minMs = Math.max(100, Number(waitCfg.minMs) || 5000);
  const maxMs = Math.max(minMs, Number(waitCfg.maxMs) || 600000);
  const requestedTimeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));
  const waitCapped = requestedTimeoutMs > CACHE_SAFE_WAIT_MS;
  return { minNew, requestedTimeoutMs, waitCapped, timeoutMs: waitCapped ? CACHE_SAFE_WAIT_MS : requestedTimeoutMs };
}

// 静默窗口：收到新消息后至少再等 minQuietAfterNewMs（默认 10 秒），防抢话；
// 同时给 quietMs 加上限，避免被模型/群友诱导导致 HTTP handler 长时间挂起。
function resolveQuietPlan(d, st, body, waitCfg) {
  const minQuietAfterNewMs = Number.isFinite(Number(waitCfg.minQuietAfterNewMs)) ? Math.max(0, Number(waitCfg.minQuietAfterNewMs)) : 10000;
  const suggestedQuietMs = Math.max(d.suggestQuietMsV2(st), minQuietAfterNewMs);
  const rawQuietMs = body.quietMs != null ? Number(body.quietMs) : suggestedQuietMs;
  const maxQuietMs = Math.max(minQuietAfterNewMs, Math.min(120000, Number(waitCfg.maxMs) || 600000));
  const quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));
  return { minQuietAfterNewMs, suggestedQuietMs, quietMs };
}

// 单轮等待次数闸门（2026-11-15）。位置在租约检查之前：已经超限就直接回「超时」，不必再占一个 15 分钟租约。
function readTurnWait(d, leaseKey) {
  const capRec = d.turnWaitCounts.get(leaseKey);
  return capRec && Date.now() - capRec.at < d.TURN_WAIT_COUNT_TTL_MS ? capRec.n : 0;
}

// 被判定无效的等待（会话重置/权限变化）不能算进「本回合等过几次」，
// 否则连续几次被拒之后，下一次等待会直接撞上限拿到 200「别等了」。
function refundTurnWait(d, leaseKey) {
  const rec = d.turnWaitCounts.get(leaseKey);
  if (rec && rec.n > 0) {
    rec.n -= 1;
    if (rec.n <= 0) d.turnWaitCounts.delete(leaseKey);
  }
}

// 只由「自己那一份租约」负责删除：超时接管后，旧等待结束时不能把新租约删掉。
function enterWaitLease(d, leaseKey, req, res) {
  const stamp = Date.now();
  d.activeWaits.set(leaseKey, stamp);
  const finishWait = () => { if (d.activeWaits.get(leaseKey) === stamp) d.activeWaits.delete(leaseKey); };
  req.on('close', finishWait);
  // 响应关闭也兜底清租约：handler 中途抛错时由外层 catch 回一个 JSON，
  // 那条路径不会经过 finishWait()，会留下 15 分钟的假 429。
  res.on('close', finishWait);
  return finishWait;
}

// 私聊「有未读没回还挂长等」（2026-12-09）：积压未回必须当待办先消费，不能挂满 240s。
function computeAwaitingReply(key, st, replyWait, d) {
  return venueOf(key).isPrivate && !replyWait
    && Array.isArray(st.unread) && st.unread.some((m) => m && !m.isSelf
      && (Number(m.time) || 0) > (Number(st.lastAiReplyAt) || 0));
}

// reply 等待：新消息会重置静默，但 timeoutMs 仍是硬预算。
async function awaitReplyWindow(d, st, run, p) {
  const { start, quietMs, timeoutMs } = p;
  const incomingAt = () => {
    const value = Number(st.lastIncomingAt);
    return Number.isFinite(value) && value > 0 ? Math.min(value, Date.now()) : start;
  };
  let lastNewAt = incomingAt();
  let observedSeq = st.lastUnreadSeq || 0;
  while (!run.aborted && Date.now() - start < timeoutMs) {
    if ((st.lastUnreadSeq || 0) !== observedSeq) {
      observedSeq = st.lastUnreadSeq || 0;
      lastNewAt = incomingAt();
    }
    const remaining = quietMs - (Date.now() - lastNewAt);
    if (remaining <= 0) break;
    await d.sleep(Math.max(1, Math.min(100, remaining, timeoutMs - (Date.now() - start))));
  }
  // 最后那次 sleep 里可能刚好卡着超时点到达一条消息，它的时间戳仍要作废上一个静默窗口。
  lastNewAt = incomingAt();
  return { arrived: (st.lastUnreadSeq || 0) > p.baseline, lastNewAt };
}

// messages 等待：只有「本次等待开始之后新到的」才算 arrived（积压照常补发，但不算新动静）。
// 等到新消息后再等「最后一条之后 quietMs 内无新消息」，上界是 timeoutMs + quietMs + 5s，
// 硬上限必须用 quietMs 而不是 maxQuietMs（2026-10-29 修），否则 MCP 侧预算对不上。
async function awaitMessagesWindow(d, st, run, p) {
  const { start, timeoutMs, minNew, baseline, quietMs } = p;
  let arrived = false;
  let lastNewAt = 0;
  while (Date.now() - start < timeoutMs && !run.aborted) {
    let nowSeq = st.lastUnreadSeq || 0;
    if (nowSeq - baseline >= minNew) {
      arrived = true;
      lastNewAt = Date.now();
      while (Date.now() - lastNewAt < quietMs && Date.now() - start < timeoutMs + quietMs + 5000 && !run.aborted) {
        if ((st.lastUnreadSeq || 0) > nowSeq) {
          nowSeq = st.lastUnreadSeq || 0;
          lastNewAt = Date.now();
        }
        await d.sleep(200);
      }
      break;
    }
    await d.sleep(300);
  }
  return { arrived, lastNewAt };
}

// 沉睡前观察记账：只有「没等到新消息且总时长达到观察窗口」或「最后一条之后安静满了观察窗口」
// 才算满足；不能因为总时长到了但最后一条才刚过 10 秒就误判满足。
function applyPreSleepBookkeeping(st, p) {
  const { replyWait, arrived, quiet, waitedMs, lastNewAt, preSleepWaitMs, timeoutMs } = p;
  const preSleepAttempt = !replyWait && timeoutMs >= preSleepWaitMs;
  const preSleepSatisfiedNow = !replyWait && (!arrived
    ? waitedMs >= preSleepWaitMs
    : (quiet && (Date.now() - lastNewAt) >= preSleepWaitMs));
  if (preSleepSatisfiedNow) {
    st.preSleepWaitSatisfiedAt = Date.now();
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
  } else if (!replyWait && !arrived) {
    // 短等待不累计：必须单次等满观察窗口（或实际安静时间已足够时由 preSleepWaitBlockedV2 放行）
    st.preSleepWaitAccumMs = 0;
  } else if (!replyWait) {
    // 等待期间有新消息：完整观察尝试才标记「已观察」，否则只清空累计。
    if (preSleepAttempt) st.preSleepWaitObservedAt = Date.now();
    st.preSleepWaitAccumMs = 0;
  }
  return { preSleepSatisfiedNow, preSleepCountsAsObservation: preSleepAttempt };
}

// 每个缓冲各自受自己的工具开关管：getUnread 管 unread，getRecent 管 recent。
// 关掉的开关不能从 newMessages 或水位里漏出去，所以在判 arrived 之前就把缓冲丢掉，而不是事后过滤。
// 取数按「已读过水位」而不是 baseline：模型思考/发消息那几秒里到达的消息才不会落在窗外（2026-10-18 修）。
function collectPending(d, st, p) {
  const { replyWait, baseline, watermarkAtRequest } = p;
  const history = replyWait
    ? [...(d.v2ToolEnabled('getUnread') ? st.unread : []),
      ...(d.v2ToolEnabled('getRecent') ? st.recentMessages : [])]
    : (Array.isArray(st.recentMessages) ? st.recentMessages : []);
  const pendingFloor = Math.min(baseline, watermarkAtRequest);
  const fullPending = [...new Map(history
    .filter((m) => m && !m.isSelf && (m.seq || 0) > pendingFloor)
    .map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
  // 有上限：一次倒 30 条旧账会把上下文挤爆。必须从最老的开始取（连续，水位才推得动）。
  const waitCap = Math.min(50, Math.max(12, Number(d.cfg.socialV2?.context?.unreadLimit) || 30));
  const pending = fullPending.length > waitCap ? fullPending.slice(0, waitCap) : fullPending;
  return { pending, pendingTruncated: fullPending.length > pending.length };
}

// 同回合续写的源头预防（2026-12-05）：把「你本轮已经说过的原话」一起交回，
// 否则她手里只有模糊印象，按同一个续写分布再吐一遍。
function buildSaidNudge(st, lastNew) {
  try {
    return buildSelfSaidNudge({
      said: Array.isArray(st.recentSelfSent) ? st.recentSelfSent : [],
      incoming: lastNew ? String(lastNew.text ?? lastNew.plain ?? '') : '',
      now: Date.now(),
      windowMs: 10 * 60 * 1000,
    });
  } catch {
    return null;
  }
}

// 闸门结果与「该怎么收尾」直接说破：只给 remainingMs 让模型自己解读，它会拿 90 秒去凑 180 秒窗口。
// 只在闸门真的放行时才说「可以收尾」，绝不诱导它提前设置潜水（那会被 400 拒绝，反而更慢）。
function buildSleepHint(d, c) {
  const { awaitingReply, preSleepBlocked, residentNow, st } = c;
  if (awaitingReply) {
    return {
      canSleepNow: false,
      hint: `这次不挂长了：还有 ${st.unread.length} 条没回的未读（newMessages 里就是），先把它们回掉；回完想继续守着再调一次 wait。`,
    };
  }
  if (preSleepBlocked) {
    const quota = `${Number.isFinite(residentNow.maxIncoming) ? `，已收 ${residentNow.incoming}/${residentNow.maxIncoming} 条` : ''}${Number.isFinite(residentNow.maxSent) ? `，已回 ${residentNow.sent}/${residentNow.maxSent} 条` : ''}`;
    return {
      canSleepNow: false,
      hint: `还能继续待着：本轮已安静 ${Math.round(residentNow.quietMs / 1000)}/${Math.round(residentNow.idleMs / 1000)} 秒${quota}。回完想等新消息就再等一会儿（别一次等太久），看到有意思的就接。到量就直接收尾，别为了「再看看」拖着不睡。`,
    };
  }
  const why = residentNow.hardHit
    ? `本轮已待满 ${Math.round(residentNow.hardMaxMs / 60000)} 分钟，兜底收尾`
    : residentNow.sentHit
      ? `本轮回满 ${residentNow.maxSent} 条了`
      : residentNow.timeHit
        ? '醒够时间了'
        : residentNow.quotaHit
          ? '本轮消息收满了'
          : `已经安静 ${Math.round(residentNow.quietMs / 1000)} 秒（沉默满 ${Math.round(residentNow.idleMs / 1000)} 秒）`;
  return { canSleepNow: true, hint: `这一轮可以直接收尾了（${why}）：${d.closingTools('withConfig')}。` };
}

function buildWaitPayload(d, c) {
  const { key, replyWait, arrived, quiet, quietMs, suggestedQuietMs, lastMessageUnfinished,
    start, waitedMs, timeoutMs, st, pendingTruncated, preSleepWaitMs, preSleepRemainingMs,
    waitCapped, requestedTimeoutMs, newMessages, readThroughSeq, saidNudge } = c;
  const hintPart = replyWait ? {} : (() => {
    const h = buildSleepHint(d, { awaitingReply: c.awaitingReply, preSleepBlocked: c.preSleepBlocked, residentNow: c.residentNow, st });
    return {
      canSleepNow: h.canSleepNow,
      countsAsObservation: c.preSleepCountsAsObservation,
      // 说明这次等待被护栏截短了：不然模型会以为「等了 600 秒还没满」而反复重试。
      ...(waitCapped ? { waitCapped: true, waitCapMs: CACHE_SAFE_WAIT_MS, requestedTimeoutMs } : {}),
      hint: h.hint,
    };
  })();
  return {
    ok: true,
    key,
    purpose: replyWait ? 'reply' : 'messages',
    arrived,
    quiet,
    quietMs,
    suggestedQuietMs,
    speakerLikelyDone: quiet,
    lastMessageUnfinished,
    timeout: replyWait ? !quiet : !arrived || (quietMs > 0 && !quiet && Date.now() - start >= timeoutMs),
    waitedMs,
    preSleepWaitSatisfied: c.preSleepSatisfiedNow,
    preSleepWaitObserved: !replyWait && !!st.preSleepWaitObservedAt,
    // 补发被上限截断时告诉模型「还有更老的没给」，它才知道要用 unread(afterSeq=readThroughSeq) 续读。
    ...(pendingTruncated ? { partial: true } : {}),
    // reply 等待没有沉睡倒计时：给了会让模型以为要先完成观察才回复。
    ...(!replyWait ? { preSleepWaitMs, preSleepWaitRemainingMs: preSleepRemainingMs } : {}),
    ...hintPart,
    newMessages,
    readThroughSeq,
    unreadCount: st.unread.length,
    ...(saidNudge
      ? {
        youAlreadySaid: saidNudge.saidTexts,
        ...(saidNudge.repeated ? { repeatWarning: saidNudge.warn, repeatSkeleton: saidNudge.shared } : {}),
      }
      : {}),
  };
}

export function createWaitRoute(deps) {
  const d = deps;
  return async function handler(req, url, res) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/wait')) return false;
    const body = await d.readBody();
    const input = readWaitInput(body, d.sendJson);
    if (!input) return true;
    const { key, replyWait } = input;
    const gated = handleWaitGates(req, key, d);
    if (gated) { d.sendJson(gated.body, gated.status); return true; }

    const waitCfg = d.cfg.socialV2?.wait ?? {};
    const timing = resolveWaitTiming(body, waitCfg);
    const st = d.getSocialV2State(key);
    // 租约按**归一后的** key 记账：`group:0123` 与 `group:123` 是同一个会话。
    const leaseKey = d.canonicalV2Key(key) ?? key;
    const maxWaitsPerTurn = Math.max(1, Math.round(Number(waitCfg.maxWaitsPerTurn) || d.MAX_WAITS_PER_TURN_DEFAULT));
    const waitsThisTurn = readTurnWait(d, leaseKey);
    if (waitsThisTurn >= maxWaitsPerTurn) {
      d.logThrottled(`wait-cap:${leaseKey}`, 30_000,
        `[wait] ${leaseKey} 本回合已等待 ${waitsThisTurn} 次（上限 ${maxWaitsPerTurn}）→ 不再挂起，提示收尾`);
      d.sendJson({
        ok: true, key, arrived: false, timeout: true, waitedMs: 0,
        newMessages: [], readThroughSeq: d.readThroughSeqV2(st), unreadCount: st.unread.length,
        capped: true,
        hint: `本回合已经等待 ${waitsThisTurn} 次，达到上限（${maxWaitsPerTurn}），这次不再继续挂起。请直接收尾：${d.closingTools('withConfig')}；有新消息会自动重新唤醒你。`,
      });
      return true;
    }
    d.turnWaitCounts.set(leaseKey, { n: waitsThisTurn + 1, at: Date.now() });
    // 同一会话只允许一个长轮询等待；租约过期视为残留，允许接管而不是永久 429。
    if (d.activeWaits.has(leaseKey) && Date.now() - d.activeWaits.get(leaseKey) < d.ACTIVE_WAIT_LEASE_MS) {
      d.sendJson({ ok: false, error: '该会话已有一个等待中的 qq_wait_for_messages，请等待它结束' }, 429);
      return true;
    }
    const finishWait = enterWaitLease(d, leaseKey, req, res);
    const run = { aborted: false };
    req.on('close', () => { run.aborted = true; });

    const quietPlan = resolveQuietPlan(d, st, body, waitCfg);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    d.cancelReplyCheckV2(key); // AI 正在主动等待，取消回复检查定时器避免重复唤醒
    // A reply wait must also include messages received while the model was reading/thinking
    // after its snapshot, before this HTTP request.
    const requestSeq = st.lastUnreadSeq || 0;
    const watermarkAtRequest = d.readThroughSeqV2(st);
    const awaitingReply = computeAwaitingReply(key, st, replyWait, d);
    if (awaitingReply) {
      d.logThrottled(`wait-awaiting-reply:${leaseKey}`, 30_000,
        `[wait] ${leaseKey} 还有 ${st.unread.length} 条未读没回 → 本次不挂长等，静默窗口后直接交付`);
    }
    const baseline = (replyWait && (d.v2ToolEnabled('getUnread') || d.v2ToolEnabled('getRecent')))
      ? d.readThroughSeqV2(st)
      : (awaitingReply ? d.readThroughSeqV2(st) : requestSeq);
    const start = Date.now();
    const window = replyWait
      ? await awaitReplyWindow(d, st, run, { start, quietMs: quietPlan.quietMs, timeoutMs: timing.timeoutMs, baseline })
      : await awaitMessagesWindow(d, st, run, { start, timeoutMs: timing.timeoutMs, minNew: timing.minNew, baseline, quietMs: quietPlan.quietMs });
    const { arrived, lastNewAt } = window;
    const waitedMs = Date.now() - start;

    // 出口复核与入口同口径：跨会话令牌即使进得来，等完也不能被判「会话已重置」。
    // 2026-12-17：currentMode 必须现取。装配时按值传进来的是那一刻的快照，等 1 秒后
    // 模式被切到 chat 时它还是 'reserved2'，403 复检永远不触发（token-economy 那条
    // "in-flight wait rechecks mode permission" 就是抓这个的）。调用方传 getCurrentMode getter。
    const modeNow = typeof d.getCurrentMode === 'function' ? d.getCurrentMode() : d.currentMode;
    if (d.socialV2.conversations.get(d.canonicalV2Key(key)) !== st ||
        (req.headers['x-agent-token'] && (modeNow !== 'reserved2' || d.socialV2.paused || d.cfg.socialV2?.enabled === false
          || !d.tokenCanReadSession(key, req.headers['x-agent-token']) || !d.v2SessionAllowed(key) || !d.v2ToolEnabled('waitMessages')))) {
      finishWait();
      refundTurnWait(d, leaseKey);
      d.sendJson({ ok: false, error: '等待期间会话已重置或权限已变化，请重新读取会话' }, 403);
      return true;
    }

    const preSleepWaitMs = d.preSleepWaitMsV2(key);
    // 闸门状态只算一次：既用于 preSleepWaitRemainingMs，也用于直接告诉模型「现在能不能收尾」。
    const preSleepBlocked = d.preSleepWaitBlockedV2(st, key);
    const residentNow = d.residentBudgetV2(st, key);
    const preSleepRemainingMs = preSleepBlocked
      ? Math.max(0, preSleepWaitMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0))
      : 0;
    const quiet = (replyWait || (arrived && quietPlan.quietMs > 0)) && (Date.now() - lastNewAt >= quietPlan.quietMs);
    const bookkeeping = applyPreSleepBookkeeping(st, {
      replyWait, arrived, quiet, waitedMs, lastNewAt, preSleepWaitMs, timeoutMs: timing.timeoutMs,
    });
    if (!replyWait) d.saveSocialV2State();

    const { pending: newMessages, pendingTruncated } = collectPending(d, st, { replyWait, baseline, watermarkAtRequest });
    const readThroughSeq = req.headers['x-agent-token'] ? d.noteModelMessagesV2(st, newMessages) : d.readThroughSeqV2(st);
    const lastNew = newMessages.length ? newMessages[newMessages.length - 1]
      : replyWait ? [...st.recentMessages].reverse().find((m) => m && !m.isSelf) : null;
    const lastMessageUnfinished = lastNew ? looksLikeUnfinished(String(lastNew.tail || lastNew.plain || lastNew.text || '')) : false;
    finishWait();
    // 这一等收到了新消息 → 等待计数归零：她接下来是「看完再说」，不是空转守夜。
    if (arrived) d.turnWaitCounts.delete(leaseKey);
    const saidNudge = buildSaidNudge(st, lastNew);

    d.sendJson(buildWaitPayload(d, {
      key, replyWait, arrived, quiet, quietMs: quietPlan.quietMs, suggestedQuietMs: quietPlan.suggestedQuietMs,
      lastMessageUnfinished, start, waitedMs, timeoutMs: timing.timeoutMs, st, pendingTruncated,
      preSleepWaitMs, preSleepRemainingMs, waitCapped: timing.waitCapped, requestedTimeoutMs: timing.requestedTimeoutMs,
      newMessages, readThroughSeq, saidNudge, awaitingReply, preSleepBlocked, residentNow,
      preSleepSatisfiedNow: bookkeeping.preSleepSatisfiedNow,
      preSleepCountsAsObservation: bookkeeping.preSleepCountsAsObservation,
    }));
    return true;
  };
}