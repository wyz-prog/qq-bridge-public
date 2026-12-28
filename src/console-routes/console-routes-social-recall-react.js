// POST /api/socialV2/recall —— 撤回她自己刚发的一条（OneBot delete_msg）
// POST /api/socialV2/react  —— 给某条消息点一个表情回应（OneBot set_msg_emoji_like）
//
// 2026-12-24：老大批的「给她的权柄」里最轻的两件。两件都只有**她主动**才会发生，
// 都被限死在很小的口子里：
//   撤回：只认自己发的、5 分钟内的、10 分钟最多 3 次。撤回是不可逆动作——撤错了
//         对方只看到消息消失，没有任何补救手段，所以窗口和次数都不能放宽。
//   回应：只加不减（set:true），1 小时最多 20 次，不对自己消息点（点了也没意义）。
// 守卫顺序照 send-poke 那条（模式 → token → 会话白名单 → 工具开关 → 暂停 → key 格式 →
// 进群白名单 → 静默 → 频率 → 真正动作），因为顺序本身就是语义：任何一条提前，错误文案就会骗人。
//
// 2026-12-27 拆：createRecallReactRoutes 原 145 行超 size 闸线。两个 handler 与它们共用的
// 守卫/通道函数提到模块级，依赖装进一个 rt/guards 小对象显式传入（不用闭包捕获）。

import { venueOf } from '../bridge-pure-utils-misc.js';

const KEY_RE = /^(group|private):(\d+)$/;

export const RECALL_WINDOW_MS = 5 * 60 * 1000;
export const RECALL_MAX_PER_10MIN = 3;
export const REACT_MAX_PER_HOUR = 20;
// 这两件都是低频小动作，等 12 秒还没回就是通道坏了，不如早点报错让她换个说法。
export const ONEBOT_TIMEOUT_MS = 12000;

// 选撤回目标（纯函数，可单测）：
// 只认 isSelf=true 且 messageId 对得上、且在窗口内、且没被撤过的那条。
// messageId 传 'last' 时取最近一条自己发的（这是她最常用的用法：「刚那句说错了」）。
export function pickRecallTarget(recentMessages, messageId, now, windowMs = RECALL_WINDOW_MS) {
  const list = Array.isArray(recentMessages) ? recentMessages : [];
  const wantLast = String(messageId ?? '').trim().toLowerCase() === 'last';
  const wanted = String(messageId ?? '').trim();
  if (!wantLast && !wanted) return { ok: false, reason: 'messageId 不能为空（也可以传 "last" 表示刚发的那条）' };
  const mine = list.filter((m) => m && m.isSelf === true && m.messageId && m.recalled !== true);
  const hit = wantLast
    ? [...mine].reverse()[0]
    : [...mine].reverse().find((m) => String(m.messageId) === wanted);
  if (!hit) return { ok: false, reason: '没找到可撤回的消息（只能撤自己发的，且要有 messageId）' };
  const at = Number(hit.time) || 0;
  if (!at || now - at > windowMs) {
    const mins = Math.round((now - at) / 60000);
    return { ok: false, reason: `那条已经过了 ${mins} 分钟，超出 ${Math.round(windowMs / 60000)} 分钟就不能撤了` };
  }
  return { ok: true, message: hit };
}

// 撤回额度（纯函数，可单测）：10 分钟 3 次，用 st.recallTimes 记。
export function recallQuotaOk(st, now, max = RECALL_MAX_PER_10MIN, windowMs = 10 * 60 * 1000) {
  const times = (Array.isArray(st?.recallTimes) ? st.recallTimes : []).filter((t) => now - Number(t) < windowMs);
  return { ok: times.length < max, used: times.length, max };
}

// 回应额度：1 小时 20 次，用 st.reactTimes 记。
export function reactQuotaOk(st, now, max = REACT_MAX_PER_HOUR, windowMs = 60 * 60 * 1000) {
  const times = (Array.isArray(st?.reactTimes) ? st.reactTimes : []).filter((t) => now - Number(t) < windowMs);
  return { ok: times.length < max, used: times.length, max };
}

function pushActionBubble(st, text, recentLimit) {
  st.recentMessages.push({
    messageId: null,
    sender: '我',
    text,
    plain: text,
    quoteTargetIsSelf: false,
    isOwner: false,
    ownerLabel: '',
    isSelf: true,
    media: [],
    hasMedia: false,
    forwardIds: [],
    hasForward: false,
    time: Date.now(),
  });
  if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
}

const ONE_BOT_ID = (v) => (/^-?\d+$/.test(String(v)) ? Number(v) : String(v));

// 2026-12-24 线上实测：bridge 里的 OneBot WebSocket 客户端会处在 closed 状态，bot.raw 直接抛
// 「SnowLuma WebSocket client closed」，而且要先干等十几秒才抛——她点了表情、撤了消息，
// 面板那边就是「没反应」。同一时刻 SnowLuma 的 HTTP 口 43ms 就能应答，所以这两件低频小动作
// 一律先走 HTTP（12 秒封顶），HTTP 只是「通道不通」时才回落 WS。
// 注意：只有传输层不通才回落；QQ 自己给的语义拒绝（比如 65002 已经点过）必须原样抛出来，
// 否则回落 WS 会把真错误吞成成功——这条分支踩过。
const TRANSPORT_ERR_RE = /WebSocket client closed|timeout|timed out|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up|OneBot 通道不可用/i;
async function callOneBotVia(io, action, params) {
  const { onebotHttpAction, bot, log } = io;
  if (typeof onebotHttpAction === 'function') {
    try {
      return await onebotHttpAction(action, params, { timeoutMs: ONEBOT_TIMEOUT_MS });
    } catch (error) {
      if (!TRANSPORT_ERR_RE.test(String(error?.message ?? error))) throw error;
      log(`[reserved2] ${action} 走 HTTP 通道不通，回落 WS：${error?.message ?? error}`);
    }
  }
  if (!bot || typeof bot.raw !== 'function') throw new Error('OneBot 通道不可用（HTTP 与 WS 都拿不到）');
  return bot.raw(action, params);
}

// 撤回与回应共用的前置守卫（顺序照 send-poke，别整理）
function makePassGuards(guards) {
  const {
    sendJson, currentMode, tokenCanSendTo, v2SessionAllowed, v2ToolEnabled, paused,
    modeAllowed, cfg, shouldBlockSilentReply,
  } = guards;
  return (req, key, toolFlag, toolName, actionLabel) => {
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return false; }
    if (currentMode !== 'reserved2') { sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${currentMode}）` }, 403); return false; }
    if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: `reserved2 模式${actionLabel}必须携带 agent token` }, 403); return false; }
    if (!tokenCanSendTo(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return false; }
    if (!v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return false; }
    if (!v2ToolEnabled(toolFlag)) { sendJson({ ok: false, error: `工具未启用：${toolName}` }, 403); return false; }
    if (paused()) { sendJson({ ok: false, error: `二代 AI 已暂停，不能${actionLabel}` }, 403); return false; }
    const m = KEY_RE.exec(key);
    if (!m) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return false; }
    const kind = m[1];
    const id = Number(m[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
      sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
      return false;
    }
    if (shouldBlockSilentReply(key)) { sendJson({ ok: false, error: `静默模式已开启，当前不允许${actionLabel}` }, 403); return false; }
    return true;
  };
}

function makeRecallHandler(rt) {
  const { readBody, sendJson, getSocialV2State, saveSocialV2State, captureSendGuard,
    cfg, log, appendActivity, shouldBlockSilentReply, callOneBot, passGuards } = rt;
  return async ({ req, url }) => {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/recall')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!passGuards(req, key, 'recall', 'qq_recall', '撤回消息')) return true;
    const messageId = String(body.messageId ?? 'last').trim();
    const st = getSocialV2State(key);
    const now = Date.now();
    const quota = recallQuotaOk(st, now);
    if (!quota.ok) { sendJson({ ok: false, error: `撤回太频繁了（10 分钟最多 ${quota.max} 次，已经用了 ${quota.used} 次）` }, 429); return true; }
    const target = pickRecallTarget(st.recentMessages, messageId, now);
    if (!target.ok) { sendJson({ ok: false, error: target.reason }, 400); return true; }
    const hit = target.message;
    const guard = captureSendGuard(key);
    try {
      guard();
      if (shouldBlockSilentReply(key)) {
        const blocked = new Error('静默模式已开启，当前不允许撤回消息');
        blocked.statusCode = 403;
        throw blocked;
      }
      await callOneBot('delete_msg', { message_id: ONE_BOT_ID(hit.messageId) });
      hit.recalled = true;
      if (!Array.isArray(st.recallTimes)) st.recallTimes = [];
      st.recallTimes.push(now);
      if (st.recallTimes.length > 100) st.recallTimes = st.recallTimes.slice(-100);
      const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
      pushActionBubble(st, `[撤回] 你撤回了自己那条：「${String(hit.plain ?? hit.text ?? '').slice(0, 40)}」`, recentLimit);
      st.lastActionAt = now;
      saveSocialV2State();
      log(`[reserved2] 工具撤回 ${key} ${hit.messageId}`);
      appendActivity(`${key} [reserved2] 工具撤回 ${hit.messageId}`);
      sendJson({ ok: true, key, messageId: String(hit.messageId), recalledText: String(hit.plain ?? hit.text ?? '').slice(0, 80) });
    } catch (error) {
      log(`[reserved2] 工具撤回失败 ${key}:`, error?.message ?? error);
      sendJson({ ok: false, error: `撤回失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
    }
    return true;
  };
}

function makeReactHandler(rt) {
  const { readBody, sendJson, getSocialV2State, saveSocialV2State, captureSendGuard,
    cfg, log, appendActivity, callOneBot, passGuards } = rt;
  return async ({ req, url }) => {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/react')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!passGuards(req, key, 'react', 'qq_react', '点表情回应')) return true;
    const messageId = String(body.messageId ?? '').trim();
    const emojiId = String(body.emojiId ?? '').trim();
    if (!messageId) { sendJson({ ok: false, error: 'messageId 不能为空' }, 400); return true; }
    if (!emojiId) { sendJson({ ok: false, error: 'emojiId 不能为空（QQ 表情 id，如 4=得意、14=微笑、66=爱心）' }, 400); return true; }
    const st = getSocialV2State(key);
    const now = Date.now();
    // 2026-12-24 实测：SnowLuma/QQ 对私聊消息直接回「emoji reactions are not supported on private messages」。
    // 与其把它抛成 500，不如在这里就说人话——她读到这句才知道「不是我坏了，是私聊没这功能」。
    if (venueOf(key).isPrivate) {
      sendJson({ ok: false, error: 'QQ 私聊不支持表情回应（只有群聊里能点），私聊里想表态就直接说话或拍一拍' }, 400);
      return true;
    }
    const quota = reactQuotaOk(st, now);
    if (!quota.ok) { sendJson({ ok: false, error: `表情回应太频繁了（1 小时最多 ${quota.max} 次）` }, 429); return true; }
    const list = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const targetMsg = list.find((m) => m && String(m.messageId) === messageId);
    if (!targetMsg) { sendJson({ ok: false, error: '这条消息不在当前会话的最近消息里（找不到就不能点）' }, 400); return true; }
    if (targetMsg.isSelf === true) { sendJson({ ok: false, error: '那是你自己发的，给自己点回应没意义' }, 400); return true; }
    const guard = captureSendGuard(key);
    try {
      guard();
      // 实测：同一条重复点同一个表情，QQ 回 OIDB error 65002「已经设置过该表情」。
      // 那正是她要的效果已经在，不该报成失败让她再点一次（再点还是这行字）。
      let alreadyLiked = false;
      try {
        await callOneBot('set_msg_emoji_like', { message_id: ONE_BOT_ID(messageId), emoji_id: /^\d+$/.test(emojiId) ? Number(emojiId) : emojiId, set: true });
      } catch (error) {
        if (!/已经设置过该表情|65002/.test(String(error?.message ?? error))) throw error;
        alreadyLiked = true;
      }
      if (!Array.isArray(st.reactTimes)) st.reactTimes = [];
      st.reactTimes.push(now);
      if (st.reactTimes.length > 200) st.reactTimes = st.reactTimes.slice(-200);
      const who = String(targetMsg.sender ?? '对方');
      const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
      pushActionBubble(st, `[表情回应] 你给 ${who} 那条点了表情${emojiId}`, recentLimit);
      st.lastActionAt = now;
      saveSocialV2State();
      log(`[reserved2] 工具点表情 ${key} ${messageId} <- ${emojiId}`);
      appendActivity(`${key} [reserved2] 工具点表情 ${messageId} <- ${emojiId}`);
      sendJson({ ok: true, key, messageId, emojiId, ...(alreadyLiked ? { alreadyLiked: true } : {}) });
    } catch (error) {
      log(`[reserved2] 工具点表情失败 ${key}:`, error?.message ?? error);
      sendJson({ ok: false, error: `表情回应失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
    }
    return true;
  };
}

export function createRecallReactRoutes(deps) {
  const rt = {
    readBody: deps.readBody,
    sendJson: deps.sendJson,
    getSocialV2State: deps.getSocialV2State,
    saveSocialV2State: deps.saveSocialV2State,
    captureSendGuard: deps.captureSendGuard,
    cfg: deps.cfg,
    log: deps.log,
    appendActivity: deps.appendActivity,
    shouldBlockSilentReply: deps.shouldBlockSilentReply,
    callOneBot: (action, params) => callOneBotVia({ onebotHttpAction: deps.onebotHttpAction, bot: deps.bot, log: deps.log }, action, params),
    passGuards: makePassGuards(deps),
  };
  return { 'POST /api/socialV2/recall': makeRecallHandler(rt), 'POST /api/socialV2/react': makeReactHandler(rt) };
}
