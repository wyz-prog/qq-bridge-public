/**
 * 「醒来说话」：一次唤醒就是一次全量上下文计费，醒着不出声等于纯亏。
 *
 * 背景（2026-10-26 实测）：34 次付费唤醒只产出 2 条消息，产出率 6%。
 * 根因不是「话太少」，而是**唤醒后不说话这条路是通的**——提示词末尾写着
 * 「自行决定是否发言」，收尾接口也不检查本轮说没说话，于是「醒来看一眼就潜回去」
 * 变成零成本选择，而它花掉的钱一点不少。
 *
 * 两条腿：
 *   1. 提示词层：buildSpeakDirective() 给出「必须出声」的硬规矩（每轮注入）。
 *   2. 收尾层：shouldRequireSpeech() 在 mark_read / 设置潜水时拦住「没说话就睡」，
 *      并留 allowSilent 显式逃生口（新消息全是表情/系统提示时）。
 *
 * 刻意不做的事：不把 replyCheck 纳入硬要求。replyCheck 是「我刚说完，回来看看有没有人回」，
 * 没人回时硬补一句就是连珠炮——那比省钱更像机器人。
 */

/** 这些唤醒原因不要求发言（bootstrap 是建会话，replyCheck 是回看有没有人回）。 */
export const SPEAK_EXEMPT_REASONS = ['bootstrap', 'replyCheck'];

/** 一条 turn 记录的有效期：超过这个时间还挂着，说明状态是陈的，别再拿它拦人。 */
export const WAKE_TURN_TTL_MS = 6 * 60 * 60 * 1000;

export function resolveSpeakConfig(cfg) {
  const w = cfg?.socialV2?.wake ?? {};
  return {
    enabled: w.forceSpeakOnWake !== false,
    ttlMs: WAKE_TURN_TTL_MS
  };
}

/** 唤醒原因形如 'atMention@seq194' / 'keyword:大肥鱼' / 'question'，只按前缀判定。 */
export function isSpeakExemptReason(reason) {
  const r = String(reason ?? '').trim();
  if (!r) return true;
  const head = r.split(/[@:（(]/)[0];
  return SPEAK_EXEMPT_REASONS.includes(head);
}

/**
 * 本轮是否必须出声。
 * @returns {boolean} true = 现在收尾（睡觉）应被拦下
 */
export function shouldRequireSpeech({
  enabled = true,
  reason = '',
  hadUnread = false,
  sentCount = 0,
  allowedSilent = false,
  turnAt = 0,
  now = Date.now(),
  ttlMs = WAKE_TURN_TTL_MS,
  observedAt = 0,
  observationTtlMs = 30 * 60 * 1000
} = {}) {
  if (!enabled) return false;
  if (allowedSilent) return false;
  if (isSpeakExemptReason(reason)) return false;
  // 已经说过话，没理由拦。
  if (Number(sentCount) > 0) return false;
  // 已完成一次有效的沉睡前观察、且观察之后没有再发言：说明「看过了、判断不必参与」。
  // 这与闸门 A 对齐——A 允许「观察后未发言即可潜水」，B 就不该反过来逼它开口，
  // 否则两者在「收尾前该不该说话」上互相打架，逼出「观察 → 被逼开口 → 观察作废 → 重观察」的循环。
  const ob = Number(observedAt) || 0;
  const obTtl = Number(observationTtlMs);
  if (ob && (!obTtl || obTtl < 0 || now - ob <= obTtl)) return false;
  // 只有「醒来时确实有新消息」才硬要求。定时唤醒且一条新消息都没有时，
  // 强行让它对着空房间说话只会制造自言自语。
  if (hadUnread !== true) return false;
  // 陈旧的 turn（比如桥接重启后残留）不该继续拦人。
  if (!turnAt || now - Number(turnAt) > ttlMs) return false;
  return true;
}

/** 每轮注入的硬规矩（bootstrap/replyCheck 返回空串，不占篇幅）。 */
export function buildSpeakDirective({ enabled = true, reason = '' } = {}) {
  if (!enabled || isSpeakExemptReason(reason)) return '';
  // 2026-11-16：主动机会没有新消息等着回，不能再拿「躺着不出声就是纯亏」逼她开口——
  // 逼出来的就是「你才白米饭味」「被骂了」这种没头没尾的话。改成：有料说，没料沉默。
  if (String(reason ?? '').split(/[@:（(]/)[0] === 'proactiveCheck') {
    return '【醒来说话】这次是主动机会，没有新消息等你回。有真话题就开口（一次说完整，别发半句）；没料就沉默，硬挤比不说话更糟。\n\n';
  }
  // 2026-10-28 22:20：原文写死「一条就够」，与「一次唤醒发多条」的新目标直接冲突
  // ——模型被这句压着，永远只发一条。改成「至少一条，想多说就一次调用传数组」，
  // 同时保留长度约束（别长篇、别刷屏），避免另一头刷屏。
  // 2026-10-30：条数上限上调（老大要求提高一次唤醒的回复量，缓解群聊任务堆叠）。
  // 2026-12-20：工具名换代（真现场：02:14 私聊，她思考里写「用 qq_send_message 发出去」，
  // 但工具清单里只有自家 her-qq-say 注册的 `qq_say`，schema 里没有 qq_send_message，
  // 于是她一个工具都不调、只输出正文，桥判「零工具不代发」→ 老大那边一条都收不到。
  // 教她用不存在的工具 = 教她别动手。这里统一改成实际名字，并写清调用形状。
  return '【醒来说话】这次唤醒已经花掉一次完整调用，躺着不出声就是纯亏。本轮有新消息就必须至少发一条：用 `qq_say`，单条写成 `qq_say({place:"group:12345678", text:"要说的话"})`（私聊把 place 换成 "private:12345678"）；想连着说几句就把 text 换成数组 `qq_say({place:"private:12345678", text:["第一句","第二句"]})`（桥接自己按真人节奏隔一两秒发，不用你掐表）。接最近一句、接梗、吐槽、反问都行。私聊没有条数限制；群里同一个人 45 秒只能一条（防刷群），所以群里多说也得走数组，一条一条硬刷会被拒。未读积压多时挑 2~3 个话题点各回一条，别只回最后一句。实在没得接就主动挑一个（"在聊啥""刚那个弄好了？"）。别用"我潜水了/没事我睡了"这类退场话凑数，那不算发言。说完再决定要不要收尾。\n\n';
}

/** 收尾被拦时的报错文案：要能让模型自己走出去，而不是反复重试。 */
export function speakBlockMessage({ reason = '', unreadCount = 0 } = {}) {
  const head = unreadCount > 0
    ? `本轮唤醒时有 ${unreadCount} 条新消息，但你一句都没说`
    : '本轮唤醒后你一句都没说';
  return `${head}。醒了就要出声：先发一条（用 \`qq_say\`，参数 {place, text}；想连说几句就传数组，私聊不限条数、群里 45 秒一条只能靠数组一次发完），接最近一句或抛个话题都行，再说收尾。如果确实不该开口（新消息全是纯表情、系统提示或你自己发的），在本次调用里加上 allowSilent=true 显式声明，就能直接收尾。`;
}
