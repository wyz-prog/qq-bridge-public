// 沉睡 / 收尾 / 唤醒安全性的纯规则（2026-12-13 第七刀从 bridge.js 搬出）
//
// 为什么搬这一族：这是「她什么时候该睡、能不能睡、睡了还能不能醒」的全部判定。
// 它们原来埋在 4 万行 bridge.js 的闭包里，只能靠起进程看行为——而这一类错的形态是
// 「她永远不说话」或「她赖着不走、任务堆积」，两种都不报错、日志干净。
// 搬出来之后，每条边界都能喂假状态直接断言，也才能进变异网。
//
// 搬迁原则：函数体一行逻辑不动，只把闭包里的 cfg 变成显式入参、Date.now() 变成 now。
//
// —— 以下是原 bridge.js 里的业务口径，原样保留 ——
// 一次唤醒 = 一段驻留，期间可以连续 wait → 看到新消息 → 回。允许收尾（沉睡）的条件（2026-10-30 定）：
//   · 安静满观察窗口（preSleepWaitMs，默认 90 秒）——「沉睡前观察」；
//   · 显式配了 maxIncoming / maxMs 且到量（配 0 = 不限）；
//   · hardMaxMs 兜底（防孤儿回合，配 0 可关）。
// 2026-10-31 口径修正：「满足任何一条就结束」——四维预算全部可配，任何一条到量都收尾，
// 否则热群里「安静观察」永远凑不满，回合没有确定性终点，任务越堆越多。
// 2026-11-04 热聊豁免：**仅私聊**，对方还在说话时，条数/时长这类「到量就走」的理由不算数。

import { isPreSleepWaitBlocked } from '../presleep-gate.js';
import { venueOf } from '../bridge-pure-utils-misc.js';

/** 显式道别的正则：最后一条入站消息是「晚安 / 拜拜 / 去忙」这类，就不必再等观察窗口。 */
export const EXPLICIT_END_RE = /(?:不聊了|不说了|晚安|睡了|先睡了|下了|先下了|拜拜|再见|走了|先走|撤了|去忙|忙了|下次再聊|下次聊|散了吧|结束|就到这|先这样|就这样吧|886|88|睡觉了|下班了|去洗澡|去吃饭了)/i;

export function isSleepingConfigV2(wc) {
  if (!wc) return false;
  if (wc.mode === 'active' || wc.triggers?.anyMessage) return false;
  return true; // diving 且不是 anyMessage 都视为「沉睡/潜水」，需要先观察
}

/**
 * 把毫秒时长渲染成人话。
 *
 * 背景（2026-10-29 修复）：原来固定用 Math.ceil(remaining / 60000) 向上取整到「分钟」，
 * 于是 5 秒的等待被说成「还需等待约 1 分钟」。模型信以为真，跑去调 qq_wait_for_messages
 * 做「更长的沉睡前观察」，一次收尾被放大成 6 次工具调用。现在按实际量级自适应。
 */
export function formatRemainingMs(ms) {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  if (v < 1000) return '不到 1 秒';
  if (v < 60000) return `约 ${Math.ceil(v / 1000)} 秒`;
  const min = Math.floor(v / 60000);
  const sec = Math.round((v % 60000) / 1000);
  return sec > 0 ? `约 ${min} 分 ${sec} 秒` : `约 ${min} 分钟`;
}

/**
 * 沉睡前还要等多久。
 *
 * 锚点取「最后入站消息」与「自己最后一次发言」中**较新**的那个：闸门有两条安静口径
 * （群里安静满窗口 / 自己说完之后安静满窗口），取较新锚点得到的就是最早能收尾的时间。
 * 只按 lastIncomingAt 算，会在热点群里永远显示「还需等 1 分 30 秒」，而实际自己说完那条
 * 口径早就够了——她会一直以为被卡住，于是不停重试 mark_read。
 *
 * 2026-12-13 修：原式 `Number(preSleepMs) || 0 - elapsed` 的优先级是
 * `preSleepMs || (0 - elapsed)`，只要 preSleepMs 非 0 就永远返回原值、不扣已过去的时间，
 * 所以「还需等待 90 秒」会重复显示 90 秒。现在显式先算 elapsed 再减。见
 * scripts/test-social-wake-rules.mjs 里「锚点 30 秒前、窗口 90 秒 → 剩 60 秒」那条。
 */
export function preSleepRemainingMs(st, preSleepMs, now = Date.now()) {
  const sends = Array.isArray(st?.sendTimes) ? st.sendTimes : [];
  const anchor = Math.max(
    Number(st?.lastIncomingAt) || 0,
    sends.length ? Number(sends[sends.length - 1]) || 0 : 0
  );
  const elapsed = anchor ? Math.max(0, now - anchor) : 0;
  return Math.max(0, (Number(preSleepMs) || 0) - elapsed);
}

/** 掉垃圾数据只留有效 QQ 号，避免「null」「{a:1}」被当成可唤醒条件绕过防永眠。上限 20 个。 */
export function normalizeSpeakerIdsV2(value) {
  if (value === undefined || value === null) return [];
  const rawList = Array.isArray(value) ? value : String(value).split(/[,，\s]+/);
  const seen = new Set();
  const clean = [];
  for (const v of rawList) {
    const s = String(v ?? '').trim();
    if (!/^[1-9]\d*$/.test(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    clean.push(s);
    if (clean.length >= 20) break;
  }
  return clean;
}

/** 最后一条入站消息是否已经是明确的道别（道别后不必再等观察窗口）。 */
export function hasExplicitEndV2(st) {
  const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
  const last = [...recent].reverse().find((m) => m && !m.isSelf);
  if (!last) return false;
  return EXPLICIT_END_RE.test(String(last.tail || last.plain || last.text || ''));
}

/**
 * 沉睡前观察窗口的时长。私聊可以单独配更长的 privatePreSleepWaitMs（默认 180 秒），
 * 缺省/非法/小于群聊值时退回群聊值。
 */
export function preSleepWaitMs(key, wakeCfg = {}) {
  const w = wakeCfg || {};
  const fallback = 180000;
  const base = Math.max(0, Number(w.preSleepWaitMs) || fallback);
  if (!venueOf(key).isPrivate) return base;
  const priv = Number(w.privatePreSleepWaitMs);
  return Number.isFinite(priv) && priv > 0 ? Math.max(base, priv) : base;
}

/**
 * 这份 WakeConfig 至少还剩一条能把她叫醒的路吗。
 *
 * hard = 任何消息 / @ / 叫名字 / 提问 / 拍一拍 / 关键词 / 指定发言人；
 * timed = 有限潜水且 sleepUntil 还没到；soft = probability > 0。
 * stale = 配置超过 24 小时没被确认过（提示「这条配置可能已经不符合当下」）。
 */
export function computeWakeSafetyV2(wc, now = Date.now()) {
  const tr = wc?.triggers || {};
  const hard = wc?.mode === 'active' || tr.anyMessage || tr.atMention || tr.nameMention || tr.question || tr.poke ||
    (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
    normalizeSpeakerIdsV2(tr.speakerIds).length > 0;
  const timed = !wc?.infinite && wc?.sleepUntil && Date.parse(wc.sleepUntil) > now;
  const soft = Number(tr.probability) > 0;
  const guaranteed = hard || timed || soft;
  const confirmedNum = Number(wc?.confirmedAt);
  const stale = !wc?.confirmedAt || !Number.isFinite(confirmedNum) || now - confirmedNum > 24 * 60 * 60 * 1000;
  return { hard, timed, soft, guaranteed, stale };
}

/**
 * 本轮的预算与「能不能收尾」。
 *
 * 上限参数统一走 limitOrInfinite：**0 / 负数 = 不限**（返回 Infinity）。
 * 绝不能用 `Number(v) || 默认值`——那会把 0 当成 falsy 悄悄换回默认值，
 * 于是「配了 0 想关掉上限」实际仍然是默认条数（同类坑见 20261030-config-silent-ignore）。
 */
export function computeResidentBudget(st, key = '', wakeCfg = {}, now = Date.now()) {
  const w = wakeCfg || {};
  const base = w.resident ?? {};
  // 分场景预算：私聊也走硬结束，但数值比群聊低一档（私聊回太多条、赖太久都像黏人）。
  const scopeCfg = venueOf(key).isPrivate
    ? (base.private && typeof base.private === 'object' ? base.private : {})
    : (base.group && typeof base.group === 'object' ? base.group : {});
  const r = { ...base, ...scopeCfg };
  const enabled = r.enabled !== false;
  const limitOrInfinite = (v, dflt, floor) => {
    if (v === undefined || v === null || v === '') return dflt;
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    if (n <= 0) return Infinity;
    return Math.max(floor, Math.round(n));
  };
  const maxIncoming = limitOrInfinite(r.maxIncoming, Infinity, 5);
  const maxMs = limitOrInfinite(r.maxMs, Infinity, 30000);
  const hardMaxMs = limitOrInfinite(r.hardMaxMs, 40 * 60 * 1000, 60000);
  const maxSent = limitOrInfinite(r.maxSent, Infinity, 1);
  const idleMs = Math.max(5000, Math.round(Number(r.idleMs) || 45000));
  // 沉睡前观察窗口：不能比 idleMs 短，否则「刚安静 45 秒就睡」等于没观察。
  const observeMs = Math.max(idleMs, Math.round(Number(w.preSleepWaitMs) || 90000));
  const turn = st?.wakeTurn && typeof st.wakeTurn === 'object' ? st.wakeTurn : null;
  const incoming = Math.max(0, Math.round(Number(turn?.incoming) || 0));
  const sent = Math.max(0, Math.round(Number(turn?.sent) || 0));
  const elapsedMs = turn?.at ? Math.max(0, now - Number(turn.at)) : 0;
  const quietMs = st?.lastIncomingAt ? Math.max(0, now - Number(st.lastIncomingAt)) : Number.POSITIVE_INFINITY;
  const idleHit = enabled && quietMs >= idleMs;
  const observeHit = enabled && quietMs >= observeMs;
  // 热聊豁免（仅私聊）：对方 100 秒前还在回话时，条数/时长「到量就走」不算——那看起来像赶着下班。
  // 群聊不能套用：热群 quietMs 永远很小，豁免等于让回合永不结束。
  const peerStillAround = venueOf(key).isPrivate
    && Number.isFinite(quietMs) && quietMs < idleMs;
  const quotaHit = enabled && Number.isFinite(maxIncoming) && incoming >= maxIncoming && !peerStillAround;
  const timeHit = enabled && Number.isFinite(maxMs) && elapsedMs >= maxMs && !peerStillAround;
  const hardHit = enabled && Number.isFinite(hardMaxMs) && elapsedMs >= hardMaxMs;
  const sentHit = enabled && Number.isFinite(maxSent) && sent >= maxSent && !peerStillAround;
  return {
    enabled, maxIncoming, maxSent, maxMs, hardMaxMs, idleMs, observeMs,
    incoming, sent, elapsedMs, quietMs,
    quotaHit, timeHit, hardHit, sentHit, idleHit, observeHit,
    // 「条数/时长是否都处于不限状态」（提示词据此换说法，别写「收满 Infinity 条」）。
    // 只看 incoming/maxMs：maxSent 是后加维度，混进来会让「只配了部分维度」被误判成全不限。
    unlimited: !Number.isFinite(maxIncoming) || !Number.isFinite(maxMs),
    exhausted: enabled && (quotaHit || timeHit || hardHit || sentHit),
    /**
     * 允许收尾：四维预算**满足任意一条**即可（2026-10-31 定）。
     * 2026-10-31 二改：观察窗口彻底退出收尾判定，只认硬阈值。
     */
    canClose: !enabled || idleHit || quotaHit || timeHit || hardHit || sentHit
  };
}

/**
 * 「沉睡前观察」闸：驻留回合还没到量、也没人说话不动，就先不许睡。
 * 先看预算能不能收尾（到量/超时/没人说话 → 直接放行），再看安静窗口是否满足。
 */
export function isPreSleepWaitBlockedByState({ st, key = '', wakeCfg = {}, now = Date.now() }) {
  if (!st) return false;
  const w = wakeCfg || {};
  if (computeResidentBudget(st, key, w, now).canClose) return false;
  // 「最后一次发言」取成功发送的时间戳（sendTimes 只做条数封顶、不做时间裁剪）。
  // 刻意不用 lastActionAt：mark_read / set_wake_config 也会更新它，会把闸门永远锁死。
  const sends = Array.isArray(st.sendTimes) ? st.sendTimes : [];
  const lastSentAt = sends.length ? Number(sends[sends.length - 1]) || 0 : 0;
  return isPreSleepWaitBlocked({
    enabled: w.preSleepWaitEnabled !== false,
    hasExplicitEnd: hasExplicitEndV2(st),
    waitMs: preSleepWaitMs(key, w),
    observationTtlMs: Number.isFinite(Number(w.observationTtlMs)) ? Number(w.observationTtlMs) : 30 * 60 * 1000,
    now,
    lastIncomingAt: Number(st.lastIncomingAt) || 0,
    preSleepWaitSatisfiedAt: Number(st.preSleepWaitSatisfiedAt) || 0,
    preSleepWaitObservedAt: Number(st.preSleepWaitObservedAt) || 0,
    lastSentAt
  });
}