// 从 src/bridge.js 第 15517-15697 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / store / sendJson）从 deps 注入。
// 拆顶层函数只为压函数体量棘轮（≥100 行），不改变任何判断顺序。

import { isSleepingConfigV2, formatRemainingMs, computeWakeSafetyV2 } from '../social/social-wake-rules.js';
import { venueOf } from '../bridge-pure-utils-misc.js';

/** 触发开关归一：显式给了就按布尔，没给就用继承值。 */
function triggerBool(inputTriggers, name, fallback) {
  return name in inputTriggers ? inputTriggers[name] === true : fallback;
}

/** 关键词归一：非数组归空；每条 trim、去空、截 100 字；最多 50 条。 */
function normalizeKeywords(rawKeywords, currentKeywords) {
  if (rawKeywords !== undefined) {
    return Array.isArray(rawKeywords)
      ? rawKeywords.map((k) => String(k ?? '').trim()).filter(Boolean).slice(0, 50).map((k) => k.slice(0, 100))
      : [];
  }
  return Array.isArray(currentKeywords) ? currentKeywords.slice(0, 50).map((k) => String(k).slice(0, 100)) : [];
}

/** 拼出下一份 wakeConfig（含 diving→active 强制、无限期、私聊强制 active）。 */
function buildNextConfig(input, current, inputTriggers, nextKeywords, key, hooks) {
  const { pickWakeTriggersV2, log } = hooks;
  const next = {
    ...current,
    mode: input.mode === 'active' ? 'active' : input.mode === 'diving' ? 'diving' : current.mode,
    infinite: typeof input.infinite === 'boolean' ? input.infinite : current.infinite,
    sleepUntil: current.sleepUntil,
    triggers: {
      // 只带已知字段（见 WAKE_TRIGGER_KEYS 的说明）；未知键一律丢弃。
      ...pickWakeTriggersV2(inputTriggers, current.triggers),
      atMention: triggerBool(inputTriggers, 'atMention', current.triggers.atMention === true),
      nameMention: triggerBool(inputTriggers, 'nameMention', current.triggers.nameMention === true),
      question: triggerBool(inputTriggers, 'question', current.triggers.question === true),
      anyMessage: triggerBool(inputTriggers, 'anyMessage', current.triggers.anyMessage === true),
      // voice 默认开，所以缺省按「不是显式 false 就是开」归一。
      voice: triggerBool(inputTriggers, 'voice', current.triggers.voice !== false),
      poke: triggerBool(inputTriggers, 'poke', current.triggers.poke === true),
      keywords: nextKeywords
    },
    batchWindowMs: Number.isFinite(Number(input.batchWindowMs)) && Number(input.batchWindowMs) >= 1000
      ? Math.min(3600000, Math.round(Number(input.batchWindowMs)))
      : current.batchWindowMs
  };
  // 从 active 切回 diving 时，若 AI 没显式保留 anyMessage，则清除，避免“潜水=每条都唤醒”的语义矛盾。
  if (next.mode === 'diving' && !('anyMessage' in inputTriggers)) {
    next.triggers.anyMessage = false;
  }
  if (next.mode === 'active') {
    next.infinite = true;
    next.sleepUntil = null;
    next.triggers.anyMessage = true;
  }
  if (typeof input.infinite === 'boolean' && next.mode !== 'active') next.infinite = input.infinite;
  // 2026-12-04 老大指令：私聊是管理员账号，彻底不要睡眠机制。任何 wake-config 设置都强制 active。
  if (venueOf(key).isPrivate) {
    next.mode = 'active';
    next.infinite = true;
    next.sleepUntil = null;
    next.triggers.anyMessage = true;
    log(`[reserved2] 私聊管理员账号强制 active，忽略睡眠设置 ${key}`);
  }
  return next;
}

/** 解析休眠窗口：infinite / sleepUntil / sleepMs / 推荐默认时长。 */
function applySleepWindow(next, input, cfg) {
  if (next.infinite) {
    next.sleepUntil = null;
  } else if (input.sleepUntil) {
    const d = new Date(String(input.sleepUntil));
    if (!Number.isNaN(d.getTime())) next.sleepUntil = d.toISOString();
  } else if (Number.isFinite(Number(input.sleepMs))) {
    let ms = Math.max(0, Math.round(Number(input.sleepMs)));
    const minMs = Math.max(0, Number(cfg.socialV2?.wake?.sleepMinMs) || 0);
    const maxMs = Number(cfg.socialV2?.wake?.sleepMaxMs) || 0;
    if (ms < minMs) ms = minMs;
    if (maxMs > 0 && ms > maxMs) ms = maxMs;
    next.sleepUntil = new Date(Date.now() + ms).toISOString();
  } else if (!next.sleepUntil && !next.infinite) {
    // 既没有无限也没有时间：使用推荐默认有限时长
    const recMin = Number(cfg.socialV2?.wake?.recommendedSleepMinMs) || 300000;
    const recMax = Number(cfg.socialV2?.wake?.recommendedSleepMaxMs) || 7200000;
    const ms = recMin + Math.random() * Math.max(0, recMax - recMin);
    next.sleepUntil = new Date(Date.now() + Math.round(ms)).toISOString();
  }
}

/** 对有限 sleepUntil 也做 min/max clamp，防止绕过 sleepMaxMs。 */
function clampSleepWindow(next, cfg) {
  if (next.infinite || !next.sleepUntil) return;
  const maxMs = Number(cfg.socialV2?.wake?.sleepMaxMs) || 0;
  const minMs = Math.max(0, Number(cfg.socialV2?.wake?.sleepMinMs) || 0);
  const until = Date.parse(next.sleepUntil);
  if (!Number.isFinite(until)) return;
  let clamped = until;
  if (minMs > 0 && clamped < Date.now() + minMs) clamped = Date.now() + minMs;
  if (maxMs > 0 && clamped > Date.now() + maxMs) clamped = Date.now() + maxMs;
  next.sleepUntil = new Date(clamped).toISOString();
}

/** 概率 / 拍一拍 / 指定成员 三项归一。 */
function normalizeTriggerFields(next, input, key, hooks) {
  if (next.triggers.probability !== undefined) {
    next.triggers.probability = Math.min(1, Math.max(0, Number(next.triggers.probability) || 0));
  }
  // 归一化拍一拍触发（只接受布尔，防脏字符串被当成 true）
  if (input.triggers && typeof input.triggers === 'object' && 'poke' in input.triggers) {
    next.triggers.poke = input.triggers.poke === true;
  }
  // 归一化“指定成员”触发：只保留正整数 QQ 号，去重，限制数量；
  // null/undefined/非法值统一清空，避免“null”被当成有效唤醒条件绕过防永眠。
  next.triggers.speakerIds = hooks.normalizeSpeakerIdsV2(next.triggers.speakerIds);
  // 私聊不适用“指定成员发言醒来”：清除以免误导/脏数据。
  if (venueOf(key).isPrivate) {
    next.triggers.speakerIds = [];
  }
}

/** 防永眠：无限期潜水必须至少留一个可触发条件；返回错误文案或 null。 */
function infiniteTriggerError(next, inputTriggers) {
  if (!next.infinite) return null;
  const tr = next.triggers ?? {};
  // 语音（voice）默认是开的，所以**继承来的 true 不能算「保留了条件」**——
  // 否则一份「所有文字触发全关、只剩默认语音」的配置会被误当成可唤醒，
  // 直接落盘并顺手吞掉这次收尾的水位（2026-11-16 修正：只有显式 voice:true 才算）。
  const hasTrigger = tr.atMention || tr.nameMention || tr.poke
    || (Array.isArray(tr.keywords) && tr.keywords.length > 0)
    || tr.question || tr.anyMessage || (Number(tr.probability) > 0)
    || (Array.isArray(tr.speakerIds) && tr.speakerIds.length > 0)
    || inputTriggers.voice === true;
  if (hasTrigger) return null;
  return '无限期潜水必须至少保留一个唤醒条件（@/名字/拍一拍/关键词/提问/anyMessage/概率>0），否则 AI 可能永眠';
}

/** 沉睡前观察闸门：返回要吐给 AI 的 payload，或 null。 */
function preSleepGatePayload(st, key, deps) {
  const preSleepMs = deps.preSleepWaitMsV2(key);
  const remaining = deps.preSleepRemainingMs(st, preSleepMs);
  const why = deps.describePreSleepBlock(st, key);
  deps.log(`[reserved2] 沉睡前观察闸门拦下 ${key} 的 wake-config：还需安静 ${formatRemainingMs(remaining)}；${why || '(原因未知)'}`);
  return {
    ok: false,
    error: `还不能立刻设置潜水/下一次唤醒：还需等待${formatRemainingMs(remaining)}无新消息，`
      + `或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。`
      + (why ? ` ${why}` : '')
      + ' 注意：只要做过一次完整观察、观察之后你**没有再发言**，就可以直接设置并沉睡——群里别人继续闲聊不算拦截理由，不用反复观察。'
      + ' 另外：从你最后一句话算起已经安静满观察窗口，也可以直接收尾（别人还在聊不等于在等你）。'
      + '**观察期间有人发新消息、尤其是有人找你，就直接接话**——那是该说话的时候，别为了收尾硬忍着不吭声。',
    preSleepWaitMs: preSleepMs,
    preSleepWaitRemainingMs: remaining
  };
}

/** 落盘：回执、配置、观察标记、计时器、通知别的模块。 */
function persistWakeConfig(st, key, next, body, deps) {
  // 2026-12-10 回执去重：set_wake_config 收尾同样落 receipt（同 mark_read 口径）。
  st.replyReceipt = { seq: deps.readThroughSeqV2(st), at: Date.now() };
  st.wakeConfig = next;
  st.wakeConfig.lastWakeAt = st.wakeConfig.lastWakeAt || 0;
  st.wakeConfig.wakeCount = st.wakeConfig.wakeCount || 0;
  st.wakeConfig.noActionCount = 0;
  st.wakeConfig.confirmedAt = Date.now();
  st.wakeConfig.confirmedBy = 'set_wake_config';
  st.lastActionAt = Date.now();
  // 与 mark_read 同口径：显式 allowSilent 收尾的回合，看门狗不强行重投。
  if (body.allowSilent === true && st.wakeTurn && typeof st.wakeTurn === 'object') {
    st.wakeTurn.silentAllowed = true;
  }
  // 已成功设置下一次唤醒：本轮沉睡前观察标记作废，下次想再睡需重新走观察。
  st.preSleepWaitSatisfiedAt = 0;
  st.preSleepWaitObservedAt = 0;
  st.preSleepWaitAccumMs = 0;
  deps.saveSocialV2State();
  deps.wakeConfigUpdatedKeys.add(key);
  deps.wakeConfigMissCount.delete(key);
  if (st.pendingWakeTimer) {
    clearTimeout(st.pendingWakeTimer);
    st.pendingWakeTimer = null;
  }
  deps.cancelReplyCheckV2(key); // AI 已主动设置新的唤醒配置，取消回复检查
  deps.setupSleepTimerV2(key);
}

export function createSocialWakeConfigRoute(deps) {
  const { readBody, sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled, getSocialV2State,
    requestedReadThroughSeqV2, pickWakeTriggersV2, log, cfg, normalizeSpeakerIdsV2,
    preSleepWaitBlockedV2, speakGateBlockV2, acknowledgeMessagesV2, readThroughSeqV2 } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/wake-config')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    const agentToken = req.headers['x-agent-token'];
    if (agentToken && !agentTokenOk(key, agentToken)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (agentToken && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (agentToken && !v2ToolEnabled('setWakeConfig')) { sendJson({ ok: false, error: '工具未启用：qq_set_wake_config' }, 403); return true; }

    const st = getSocialV2State(key);
    const throughSeq = requestedReadThroughSeqV2(st, body, !!agentToken);
    // Preserve the deployed behavior: with markRead disabled, update wake configuration only.
    const acknowledgeOnClose = throughSeq !== null && v2ToolEnabled('markRead');
    const input = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
    const current = st.wakeConfig;
    const inputTriggers = input.triggers && typeof input.triggers === 'object' && !Array.isArray(input.triggers) ? input.triggers : {};
    const nextKeywords = normalizeKeywords(inputTriggers.keywords, current.triggers.keywords);

    const next = buildNextConfig(input, current, inputTriggers, nextKeywords, key, { pickWakeTriggersV2, log });
    applySleepWindow(next, input, cfg);
    clampSleepWindow(next, cfg);
    normalizeTriggerFields(next, input, key, { normalizeSpeakerIdsV2 });

    const infErr = infiniteTriggerError(next, inputTriggers);
    if (infErr) { sendJson({ ok: false, error: infErr }, 400); return true; }

    // 沉睡前强制观察窗口：除非对方明确结束、或已经安静/等待足够时间，否则不允许 AI 聊两句就设置潜水。
    if (isSleepingConfigV2(next) && preSleepWaitBlockedV2(st, key)) {
      sendJson(preSleepGatePayload(st, key, deps), 400);
      return true;
    }
    // 「醒来说话」：只有在真的要结束这轮（确认未读或转潜水）时才检查。
    if (acknowledgeOnClose || isSleepingConfigV2(next)) {
      const speakBlock = speakGateBlockV2(st, body.allowSilent === true);
      if (speakBlock) { sendJson({ ok: false, error: speakBlock, needSpeak: true }, 400); return true; }
    }
    const markedCount = acknowledgeOnClose ? acknowledgeMessagesV2(st, throughSeq) : 0;
    persistWakeConfig(st, key, next, body, deps);
    log(`[reserved2] 更新唤醒配置 ${key}: mode=${next.mode} infinite=${next.infinite} sleepUntil=${next.sleepUntil ?? 'null'}`);
    // 与 mark_read 的 hint 对称：带上 throughSeq 时已同时确认已读，明确告诉她不要再补一次 mark_read
    // （2026-11-12，同一件事两步走 = 两次全量上下文）。
    sendJson({ ok: true, key, markedCount, unreadCount: st.unread.length, readThroughSeq: readThroughSeqV2(st), wakeConfig: next, wakeSafety: computeWakeSafetyV2(next),
      hint: acknowledgeOnClose
        ? `已同时标记 ${markedCount} 条已读并设好下一次唤醒，本轮收尾完成，不要再调 qq_mark_read。`
        : undefined });
    return true;
  };
}