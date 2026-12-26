// 上线补历史消息（socialV2.history）的纯逻辑。
//
// ── 来源与许可 ──────────────────────────────────────────────────────────
// 移植自 Mieksido/SurfCore v0.6.17 的 src/history-catchup.js（MIT）。
// SurfCore 与本仓库同源于 Derpyu520 的 qq-bridge，故版权人一致：
// Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors
// 本文件内容与原文件逐字节一致（sha256 0302c655…），未作逻辑改动，便于日后回比上游。
// 移植日期：2026-10-28
// ────────────────────────────────────────────────────────────────────────
//
// 背景：桥接/QQ 掉线期间，SnowLuma 不会把消息补发过来；这些消息只存在 QQ 的历史记录里。
// 每次重新上线时用 OneBot 的 get_group_msg_history / get_friend_msg_history 取回最近几条，
// 只把「水位之后、本地没存过」的消息并入未读，避免：
//   · 把已经在 recent/unread 里的消息再灌一遍（模型看到重复内容）；
//   · 把几小时前的旧消息当成刚发生的新消息；
//   · 断线重连风暴时反复请求/反复唤醒（桥接侧另有节流）。
//
// 这个模块不碰网络、不读写文件，只做归一化/水位/挑选，方便单测。

/** 默认值：用户要求「默认勾选打开」，所以缺省必须是 enabled=true。 */
import { clampIntRound as clampInt } from './shared-utils.js';
export const DEFAULT_HISTORY_CATCHUP = Object.freeze({
  enabled: true,
  limit: 30,
  maxAgeMinutes: 720,
  wake: true,
  includePrivate: true,
});



function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * 归一化 socialV2.history。
 * config.json 是用户可编辑的，字段可能缺失/写成字符串/负数；这里统一收敛，
 * 保证调用方拿到的永远是完整、可用的配置。
 */
export function normalizeHistoryConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: boolOr(source.enabled, DEFAULT_HISTORY_CATCHUP.enabled),
    limit: clampInt(source.limit, DEFAULT_HISTORY_CATCHUP.limit, 1, 100),
    maxAgeMinutes: clampInt(source.maxAgeMinutes, DEFAULT_HISTORY_CATCHUP.maxAgeMinutes, 1, 10080),
    wake: boolOr(source.wake, DEFAULT_HISTORY_CATCHUP.wake),
    includePrivate: boolOr(source.includePrivate, DEFAULT_HISTORY_CATCHUP.includePrivate),
  };
}

/**
 * 计算「只补这之后」的水位（毫秒时间戳）。
 *
 * 取三者最大值：
 *   · lastIncomingAt —— 桥接最后一次收到消息的本地时间；
 *   · lastHistoryMessageTime —— 上一次补历史时见到的最新远端时间；
 *   · 最近消息里的 time —— 防止状态文件里水位字段丢失后重复灌入。
 *
 * 本地到达时间（Date.now）通常比 QQ 消息的 time 晚 1~3 秒，直接比较会把「停机前最后
 * 几秒」的历史消息误判成旧消息。所以这里减去 toleranceMs（默认 5 秒）；重复由
 * messageId 去重兜底，宁可重叠几秒，也不要漏掉最后一条。
 */
export function historyWatermark(state, { now = Date.now(), maxAgeMs, toleranceMs = 5000 } = {}) {
  const windowMs = Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : DEFAULT_HISTORY_CATCHUP.maxAgeMinutes * 60_000;
  const floor = now - windowMs;
  let watermark = floor;
  const consider = (value) => {
    const n = Number(value);
    if (Number.isFinite(n) && n > watermark) watermark = n;
  };
  consider(state?.lastIncomingAt);
  consider(state?.lastHistoryMessageTime);
  for (const message of Array.isArray(state?.recentMessages) ? state.recentMessages : []) {
    if (message && typeof message === 'object') consider(message.time);
  }
  return Math.max(floor, watermark - Math.max(0, Number(toleranceMs) || 0));
}

/**
 * 从历史消息候选里挑出真正要补的。
 *
 * 候选必须是桥接已经归一化过的对象：
 *   { messageId, time, userId, sender, text, plain, tail, isSelf, isOwner, media, forwardIds }
 *
 * 过滤规则：
 *   · messageId 为空、time 非法 → 跳过（没有稳定 id 就无法去重）；
 *   · 早于水位 / 早于时间窗 / 晚于未来 2 分钟（时钟漂移）→ 跳过；
 *   · 已在 existingIds 里 → 跳过（避免和实时消息重复）；
 *   · 发送者在 deny.users 里 → 跳过（黑名单不能借历史消息绕过）；
 *   · 最多保留最新 limit 条（历史接口按时间升序返回；超限时丢最旧的）。
 */
export function selectMissedHistory(candidates, {
  watermark = 0,
  now = Date.now(),
  maxAgeMs,
  limit = DEFAULT_HISTORY_CATCHUP.limit,
  existingIds = [],
  blockedUsers = [],
  // 2026-11-19 新增：按文本去重。QQ 历史里会回显她刚发出去的话（isSelf=true），
  // 实时发送时已记过一条（sender='我'），补历史又灌一条（sender=昵称），
  // 于是她自己的话在上下文里出现两次，还会被当成「对方说的」。
  // 这里拿最近消息的 {text,time} 兜一层：同文本 ±recentTextWindowMs 内视为同一条。
  recentSnippets = [],
  // 2026-11-22 根修：窗口从 120000 收到 10000，且**改成单方向**（见下面 textSeen）。
  // 旧的对称 ±120s 在线上一次都没起过作用 —— 真实补历史发生在掉线几小时之后，
  // 待补条目与最近消息的 |Δt| 恒大于 2 分钟。窗口再大也没用，方向才是关键。
  recentTextWindowMs = 10000,
  futureToleranceMs = 120000,
} = {}) {
  const windowMs = Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : DEFAULT_HISTORY_CATCHUP.maxAgeMinutes * 60_000;
  const floor = Math.max(Number(watermark) || 0, now - windowMs);
  const ceiling = now + Math.max(0, Number(futureToleranceMs) || 0);
  const seen = new Set(existingIds instanceof Set ? existingIds : Array.isArray(existingIds) ? existingIds : []);
  const blocked = new Set((Array.isArray(blockedUsers) ? blockedUsers : []).map((value) => String(value)));
  const norm = (s) => String(s ?? '').replace(/\s+/g, '').slice(0, 120);
  const snippets = (Array.isArray(recentSnippets) ? recentSnippets : [])
    .filter((m) => m && Number.isFinite(Number(m.time)))
    .map((m) => ({ text: norm(m.text ?? m.plain), time: Number(m.time) }));
  const textSeen = (candidate) => {
    const t = norm(candidate.plain ?? candidate.text);
    if (!t || t.length < 4) return false;
    const tm = Number(candidate.time) || 0;
    if (!tm) return false;
    // ── 时间窗口必须是单方向的（2026-11-22）────────────────────────────
    // 一条刚被她发出去的话，在本地和 QQ 历史里各有一份：
    //   本地入账（sendMessagesV2）：time = 本机 Date.now()，没有 messageId；
    //   历史回显（catchUpLostHistory）：time = QQ 服务器时间，带 messageId。
    // QQ 服务器时间恒 ≤ 本机时间（差 95~2418ms，实测 16/16 组都在这一侧），
    // 所以「本地入账晚于回显」才是同一条；反过来（回显晚于本地入账）只可能是
    // 她先说了一句、过几秒又说了一句更晚的——那是两句话，吞掉就是丢记忆。
    // 对称窗口会把这一侧也一起吞，这是旧的 ±120s 写法除了窗口过大之外的第二个错。
    const windowMs = Math.max(0, Number(recentTextWindowMs) || 0);
    return snippets.some((s) => s.text === t && s.time > tm && s.time - tm <= windowMs);
  };
  const picked = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate || typeof candidate !== 'object') continue;
    const id = String(candidate.messageId ?? '').trim();
    if (!id || seen.has(id)) continue;
    const time = Number(candidate.time);
    if (!Number.isFinite(time) || time <= 0 || time < floor || time > ceiling) continue;
    if (candidate.userId && blocked.has(String(candidate.userId))) continue;
    // 2026-11-19 根修：她自己的回显一律不补（只有「主人用小吉的号手动打的」例外）。
    // 理由：桥接发出去时已经记过一条；QQ 历史按 messageId 去重对不上（实时发送没有 messageId），
    // 按文本去重也兜不住媒体（她发图，历史回显是「[图片]」，文本完全不同），
    // 结果同一句/同一张图在她上下文里出现两次，还会被读成「别人说的」。
    // 主人手动打的那些（isSelf + byHuman）必须保留，那是老大借她号说的话。
    if (candidate.isSelf === true && candidate.byHuman !== true) continue;
    if (textSeen(candidate)) continue;
    seen.add(id);
    picked.push(candidate);
  }
  picked.sort((a, b) => Number(a.time) - Number(b.time));
  const cap = clampInt(limit, DEFAULT_HISTORY_CATCHUP.limit, 1, 100);
  if (picked.length > cap) picked.splice(0, picked.length - cap);
  return picked;
}

/** 统计一次补历史里「群友消息 / 自己以前发的消息」各多少条。 */
export function summarizeHistoryCatchup(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let incoming = 0;
  let self = 0;
  for (const message of list) {
    if (!message || typeof message !== 'object') continue;
    if (message.isSelf) self += 1;
    else incoming += 1;
  }
  return { incoming, self, total: incoming + self };
}

/** 给唤醒提示/控制台用的一行摘要；没有补到消息时返回空串。 */
export function buildHistoryCatchupLine(summary) {
  const incoming = Math.max(0, Number(summary?.incoming) || 0);
  const self = Math.max(0, Number(summary?.self) || 0);
  if (!incoming && !self) return '';
  const parts = [];
  if (incoming) parts.push(`${incoming} 条群友/好友消息`);
  if (self) parts.push(`${self} 条你自己以前发过的消息`);
  return `【上线补历史】桥接从 QQ 历史记录补回 ${parts.join('、')}。`;
}

/** 历史消息对象上的标记字段名：模型看到 true 就知道这是补看的历史，不是刚发生的新消息。 */
export const HISTORY_MESSAGE_FLAG = 'history';
