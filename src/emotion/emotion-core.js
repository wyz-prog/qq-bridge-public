// 情绪系统 · 基座（2026-12-11 从 emotion-lib.js 拆出，第一刀：只搬不改）
//
// 这里放"所有人都要用、且不依赖别人"的东西：常量、记录形状、配置解析、衰减与昼夜水位。
//
// 不做什么：
//   · 不碰文件（持久化在 emotion-store.js）；
//   · 不判情境（事件识别与疲惫累计在 emotion-fatigue.js）；
//   · 不拼提示词（在 emotion-lib.js）。
// 依赖方向：本文件不 import 上面任何一个，谁都可以 import 我。

import { stripLeadingQuote } from '../roast-lib.js';
import { ATTRIBUTION_DEFAULTS } from './emotion-modulation-lib.js';
import { numClamped as num } from '../shared-utils.js';

export const EMOTION_KEYS = Object.freeze([
  'joy', 'anger', 'sadness', 'anxiety', 'affection', 'playfulness', 'shyness', 'fatigue',
  // 2026-11-09 第二批：更「人」的情绪（孤独/失落/安心/烦躁）。
  // 这些不是「事件触发」的主情绪，而是长期状态/被对待方式沉淀下来的底色——
  // 让她在「被冷落」「很久没人理」「一直很平稳」时有对应的内在感受，而不是只有喜怒哀乐。
  'lonely', 'disappointed', 'content', 'irritated'
]);

export const EMOTION_LABELS = Object.freeze({
  joy: '开心',
  anger: '生气',
  sadness: '伤心',
  anxiety: '不安',
  affection: '亲近',
  playfulness: '玩心',
  shyness: '害羞',
  fatigue: '困倦',
  lonely: '孤独',
  disappointed: '失落',
  content: '安心',
  irritated: '烦躁'
});

export const EMOTION_DEFAULTS = Object.freeze({
  enabled: true,
  includeInPrompt: true,
  // 群聊普通消息的折减；被点名/被引用时按 1 倍算。
  groupScale: 0.55,
  // 老大说话的影响略放大：她更在意他的态度。
  ownerScale: 1.15,
  // 衰减倍率：>1 更慢，<1 更快。
  decayScale: 1,
  // 单次情绪事件的 delta 封顶（2026-11-21）：原 attack 固定 +28 太夸张，
  // 老大要「情绪看整体，别按说话人分档」。实测封顶 14/20 会牵一发动全身——
  // 跨人传导涨不动、主导情绪翻不过去、整体心情沉不下来（破坏 emotion-people 语义）。
  // 真正的问题不是「单次幅度大」，而是「连续被骂三次记三个一模一样的 +28」——
  // 那个交给下面的 dampPerRepeat（重复递减）解决，幅度本身保持原样以维持情绪动力学。
  // 默认 0=不封顶；想封顶可手动设 20（会牺牲上述语义）。
  eventCap: 0,
  // 同类型事件 10 分钟内的边际递减系数（原硬编码 0.35）。越大衰减越快，
  // 防「被骂三次记三个一模一样的 +28」。0=不递减（回退）。
  dampPerRepeat: 0.5,
  // 低于这个强度就不主动表现，避免一直端着情绪演。
  promptThreshold: 30,
    baseline: Object.freeze({
    joy: 45,
    anger: 8,
    sadness: 8,
    anxiety: 10,
    affection: 55,
    playfulness: 45,
    shyness: 15,
    fatigue: 25,
    // 第二批：长期底色，基线压低（没被冷落时不应自带孤独/失落）。
    lonely: 12,
    disappointed: 6,
    content: 50,
    irritated: 8
  }),
  halfLifeMs: Object.freeze({
    joy: 2 * 60 * 60 * 1000,
    anger: 90 * 60 * 1000,
    sadness: 8 * 60 * 60 * 1000,
    anxiety: 3 * 60 * 60 * 1000,
    affection: 48 * 60 * 60 * 1000,
    playfulness: 3 * 60 * 60 * 1000,
    shyness: 45 * 60 * 1000,
    fatigue: 6 * 60 * 60 * 1000,
    // 孤独/失落是「被冷落」沉淀的，淡得慢；安心是平稳状态的余韵，也慢；烦躁来得快去得也快。
    lonely: 14 * 60 * 60 * 1000,
    disappointed: 12 * 60 * 60 * 1000,
    content: 10 * 60 * 60 * 1000,
    irritated: 2 * 60 * 60 * 1000
  }),
  // 主动联系被冷落的处理：连续多次主动发都没回 → 先不主动找对方（歇一阵）。
  // 只针对「她主动发起」的私聊消息（距上次收到对方消息超过 initGapMs 才算发起），
  // 对方刚发来的回复 NEVER 被拦（那叫回消息，不是主动找人）。
  outreach: {
    enabled: true,
    initGapMs: 3 * 60 * 1000,
    maxIgnored: 3,
    recoverMs: 6 * 60 * 60 * 1000,
    // 两不误（2026-11-10）：感受早出现、行为软退避。
    // noReplyMs：主动发后给对方多久的合理回复时间，过了才开始「有点讪讪的」。
    noReplyMs: 3 * 60 * 1000,
    // 第 n 次没回 → 下次主动发起的最短间隔 baseBackoffMs * 2^(n-1)，钳在 maxBackoffMs。
    // 第一次没回就收敛（5 分钟内不追），但永不彻底封死（上限 6h 后仍会再试一次）。
    baseBackoffMs: 5 * 60 * 1000,
    maxBackoffMs: 6 * 60 * 60 * 1000,
    // 时间驱动的情绪 tick：每 tickCooldownMs 最多涨一次，防止反复生成提示词把情绪堆爆。
    tickCooldownMs: 30 * 60 * 1000,
    tickLonely: 6,
    tickDisappointed: 7,
    tickAffection: -2,
    tickCap: 80
  }
});

export const MAX_HISTORY = 24;
export const MAX_CONVERSATIONS = 200;

export function clamp01to100(n) {
  return Math.max(0, Math.min(100, n));
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * 「越聊越嗨」的软上限（2026-11-16）。
 * 光靠聊天最多把正向情绪推到 80：再往上要真发生值得开心的事（被夸/被亲近）。
 * 没有它时，5 连击×老大系数 = 单条 +17，配 2 小时半衰期，只要有一个人在说话，
 * joy/playfulness 就永远钉在 100 —— 注入文本变成「永远是特别开心」，等于没情绪。
 */
export const CHATBOOST_SOFT_CAP = 80;
/** 低于这个水位时聊天增益全额生效，再往上按剩余空间线性衰减。 */
export const CHATBOOST_TAPER_FROM = 55;

/**
 * 按剩余空间衰减正向增益；负向增量原样返回（负向由调用方自己加 floor）。
 * @param {number} current 当前值
 * @param {number} amount 原始增量
 */
export function softGain(current, amount, cap = CHATBOOST_SOFT_CAP, from = CHATBOOST_TAPER_FROM) {
  const a = Number(amount);
  if (!Number.isFinite(a) || a === 0) return 0;
  if (a < 0) return a;
  const c = Number.isFinite(Number(current)) ? Number(current) : 0;
  const hi = Math.max(from + 1, Number(cap) || CHATBOOST_SOFT_CAP);
  if (c >= hi) return 0;
  if (c <= from) return a;
  return a * ((hi - c) / (hi - from));
}

/** 合并 config.json 的 socialV2.emotion；缺省/非法值回落默认。 */
export function resolveEmotionConfig(cfg) {
  const v2 = (cfg && cfg.socialV2) || {};
  const raw = (v2.emotion && typeof v2.emotion === "object") ? v2.emotion : {};
  // 根因已修（2026-11-10）：/api/socialV2/config 写回现在对 emotion 做浅合并，
  // 未知子段不再被净化，参数统一放 socialV2.emotion.outreach 一处即可。
  // 仍兼容读取历史独立段 socialV2.emotionOutreach（旧文件/旧控制台），两处都写时它优先。
  const ocSeg = (v2.emotionOutreach && typeof v2.emotionOutreach === "object") ? v2.emotionOutreach : {};
  const oraw = { ...(raw.outreach || {}), ...ocSeg };
  return {
    enabled: raw.enabled !== false,
    includeInPrompt: raw.includeInPrompt !== false,
    groupScale: num(raw.groupScale, EMOTION_DEFAULTS.groupScale, 0, 2),
    ownerScale: num(raw.ownerScale, EMOTION_DEFAULTS.ownerScale, 0, 2),
    decayScale: num(raw.decayScale, EMOTION_DEFAULTS.decayScale, 0.1, 10),
    eventCap: num(raw.eventCap, EMOTION_DEFAULTS.eventCap, 0, 100),
    dampPerRepeat: num(raw.dampPerRepeat, EMOTION_DEFAULTS.dampPerRepeat, 0, 2),
    // 第二阶段两个开关（2026-12-15）：透传给 applyEmotionEvent。
    // config.json 里写在 socialV2 顶层或 socialV2.emotion 里都能读到（默认关）。
    temperWeights: (v2.temperWeights && typeof v2.temperWeights === 'object') ? v2.temperWeights
      : ((raw.temperWeights && typeof raw.temperWeights === 'object') ? raw.temperWeights : {}),
    emotionPersonality: (v2.emotionPersonality && typeof v2.emotionPersonality === 'object') ? v2.emotionPersonality
      : ((raw.emotionPersonality && typeof raw.emotionPersonality === 'object') ? raw.emotionPersonality : {}),
    emotionScale: (v2.emotionScale && typeof v2.emotionScale === 'object') ? v2.emotionScale
      : ((raw.emotionScale && typeof raw.emotionScale === 'object') ? raw.emotionScale : {}),
    promptThreshold: num(raw.promptThreshold, EMOTION_DEFAULTS.promptThreshold, 0, 100),
    baseline: { ...EMOTION_DEFAULTS.baseline, ...(raw.baseline || {}) },
    halfLifeMs: { ...EMOTION_DEFAULTS.halfLifeMs, ...(raw.halfLifeMs || {}) },
    // 困倦的昼夜节律。必须放在这里：情绪事件表没有任何一条会加 fatigue
    // （被骂只会让她生气，不会让她困），没有它，困倦就永远是基线那点值。
    circadian: {
      enabled: raw.circadian?.enabled !== false,
      hours: Array.isArray(raw.circadian?.hours) && raw.circadian.hours.length === 24
        ? raw.circadian.hours.map((n) => Math.max(0, Math.min(100, Number(n) || 0)))
        : CIRCADIAN_FATIGUE,
      // 每 20 分钟向水位抹平多少比例差距（0.4 = 抹平 40%）
      pull: num(raw.circadian?.pull, 0.4, 0.01, 1),
      windowMs: num(raw.circadian?.windowMs, 20 * 60 * 1000, 60000, 24 * 60 * 60 * 1000)
    },
    // 越聊越嗨：互动本身把困倦压下去、把精神抬起来。
    // 这一块只是「空闲作息锚点」之外的拉力 —— 曲线决定她「没事做时」该多困，
    // 聊得投入可以暂时离开它；对话停下后由 applyCircadianFatigue 把她拉回作息。
    chatBoost: {
      enabled: raw.chatBoost?.enabled !== false,
      // 每次互动把困倦压下去多少（随连击放大，但被钳在 floorFatigue 之上）
      fatigueCut: num(raw.chatBoost?.fatigueCut, 7, 0, 40),
      // 同时抬起来的正向情绪
      joyAdd: num(raw.chatBoost?.joyAdd, 3, 0, 40),
      playfulnessAdd: num(raw.chatBoost?.playfulnessAdd, 3, 0, 40),
      // 困倦下限：不会聊到「负数」，再嗨也有个底
      floorFatigue: num(raw.chatBoost?.floorFatigue, 10, 0, 100),
      // 2026-11-16 老大拍板「保留一点困意」：下限跟着昼夜水位抬。
      // 白天下限仍是 floorFatigue（聊嗨了不困）；深夜水位 90+ 时下限 ≈ 90×0.35 ≈ 32，
      // 聊得再投入也还剩一点困意，不会整夜恒钉在 10 像永动机。
      nightFloorRatio: num(raw.chatBoost?.nightFloorRatio, 0.35, 0, 0.8),
      // 距上次互动多久算「还在聊」：超过就连击归零，作息重新接管
      livelyWindowMs: num(raw.chatBoost?.livelyWindowMs, 120000, 5000, 3600000),
      // 连击上限：再怎么聊也不会无限叠加
      maxStreak: num(raw.chatBoost?.maxStreak, 5, 1, 20)
    },
    // 真人疲惫累计（2026-12-04，双过程模型 Process S）：
    // chatBoost 只是「主观提神」（像咖啡因遮蔽腺苷信号），底下这份负担照常累积；
    // 只有静默休息才清除。显示/唤醒读 effectiveFatigueOf 的合成值，不再只读主观值。
    fatigueLoad: {
      enabled: raw.fatigueLoad?.enabled !== false,
      // 清醒每小时的基础累积（白天 6/h，夜间 ×nightMultiplier）
      wakeRatePerHour: num(raw.fatigueLoad?.wakeRatePerHour, 6, 0, 60),
      nightMultiplier: num(raw.fatigueLoad?.nightMultiplier, 2.5, 1, 6),
      nightFromHour: num(raw.fatigueLoad?.nightFromHour, 23, 0, 23),
      nightToHour: num(raw.fatigueLoad?.nightToHour, 7, 0, 23),
      // 每条入站消息的活动消耗（群聊无人点名会折减，吵架反而更耗神）
      msgCost: num(raw.fatigueLoad?.msgCost, 1.5, 0, 20),
      msgNightMultiplier: num(raw.fatigueLoad?.msgNightMultiplier, 2.0, 1, 6),
      // 2026-12-10：聊天耗神单独记在 chatLoad 上（急性疲劳），不混进睡眠压力。
      // 上限 12：再热闹的一晚也就「聊得有点乏」，不会把总账顶死；
      // 1.5 小时自然退掉——人放下手机歇一会儿就缓过来了。
      chatCap: num(raw.fatigueLoad?.chatCap, 12, 0, 40),
      chatTauHours: num(raw.fatigueLoad?.chatTauHours, 1.5, 0.2, 12),
      // 静默多久开始恢复、恢复速率（相当于闭眼小睡，真睡期间自然也走这条）
      idleRecoverAfterMs: num(raw.fatigueLoad?.idleRecoverAfterMs, 20 * 60 * 1000, 60000, 6 * 60 * 60 * 1000),
      recoverRatePerHour: num(raw.fatigueLoad?.recoverRatePerHour, 18, 0, 100),
      // 合成显示值时负荷的权重（1 = 真实负担直接压过主观兴奋）
      displayWeight: num(raw.fatigueLoad?.displayWeight, 1, 0, 2),
      maxLoad: num(raw.fatigueLoad?.maxLoad, 100, 10, 200),
      // 老账没有负荷锚点时，从当天 07:00 醒来算起，最多回溯几小时（别凭空造太多）
      maxCatchupHours: num(raw.fatigueLoad?.maxCatchupHours, 8, 0, 24)
    },
    // 情绪自评（2026-11-27）：由模型在回复末尾打 [[feel:...]] 产生事件。
    // 本文件只做透传，解析/钳位/降级都在 emotion-appraisal.js，避免循环依赖。
    appraisal: (raw.appraisal && typeof raw.appraisal === 'object') ? raw.appraisal : {},
    // 情境归因（2026-11-19）：是她先惹的，别人说气话时不再往 anger 上加码。
    attribution: {
      enabled: raw.attribution?.enabled !== false,
      windowMs: num(raw.attribution?.windowMs, ATTRIBUTION_DEFAULTS.windowMs, 60000, 60 * 60 * 1000),
      weakWindowMs: num(raw.attribution?.weakWindowMs, ATTRIBUTION_DEFAULTS.weakWindowMs, 10000, 60 * 60 * 1000),
      angerScale: num(raw.attribution?.angerScale, ATTRIBUTION_DEFAULTS.angerScale, 0, 1)
    },
    // 唤醒意愿阈值：只有情绪越线时才压低「偶发参与」类唤醒，强触发由桥接保护。
    reluctance: {
      enabled: raw.reluctance?.enabled !== false,
      anger: num(raw.reluctance?.anger, 55, 0, 100),
      coldAffection: num(raw.reluctance?.coldAffection, 32, 0, 100),
      fatigue: num(raw.reluctance?.fatigue, 70, 0, 100),
      sadness: num(raw.reluctance?.sadness, 58, 0, 100),
      threshold: num(raw.reluctance?.threshold, 0.45, 0, 1)
    },
    // 主动联系被冷落的处理（2026-11-09）。
    outreach: {
      enabled: oraw.enabled !== false,
      initGapMs: num(oraw.initGapMs, EMOTION_DEFAULTS.outreach.initGapMs, 60000, 24 * 60 * 60 * 1000),
      maxIgnored: num(oraw.maxIgnored, EMOTION_DEFAULTS.outreach.maxIgnored, 1, 20),
      recoverMs: num(oraw.recoverMs, EMOTION_DEFAULTS.outreach.recoverMs, 60000, 7 * 24 * 60 * 60 * 1000),
      noReplyMs: num(oraw.noReplyMs, EMOTION_DEFAULTS.outreach.noReplyMs, 30000, 24 * 60 * 60 * 1000),
      baseBackoffMs: num(oraw.baseBackoffMs, EMOTION_DEFAULTS.outreach.baseBackoffMs, 30000, 24 * 60 * 60 * 1000),
      maxBackoffMs: num(oraw.maxBackoffMs, EMOTION_DEFAULTS.outreach.maxBackoffMs, 60000, 7 * 24 * 60 * 60 * 1000),
      tickCooldownMs: num(oraw.tickCooldownMs, EMOTION_DEFAULTS.outreach.tickCooldownMs, 60000, 24 * 60 * 60 * 1000),
      tickLonely: num(oraw.tickLonely, EMOTION_DEFAULTS.outreach.tickLonely, 0, 30),
      tickDisappointed: num(oraw.tickDisappointed, EMOTION_DEFAULTS.outreach.tickDisappointed, 0, 30),
      tickAffection: num(oraw.tickAffection, EMOTION_DEFAULTS.outreach.tickAffection, -20, 0),
      tickCap: num(oraw.tickCap, EMOTION_DEFAULTS.outreach.tickCap, 30, 100)
    }
  };
}

export function createEmotionRecord(cfg, now = Date.now()) {
  const ecfg = cfg || resolveEmotionConfig({});
  const emotions = {};
  for (const key of EMOTION_KEYS) emotions[key] = Number(ecfg.baseline[key]) || 0;
  return {
    emotions,
    updatedAt: now,
    lastCause: '',
    lastCauseByKey: {},
    lastEventAt: 0,
    lastEventType: '',
    history: [],
    // 主动联系被冷落的状态（2026-11-09）：按会话分桶，连续主动发都没回 → 先不主动找对方。
    outreachByPeer: {}
  };
}

/** 主动联系被冷落状态的默认值。 */
export function defaultOutreach() {
  return { lastInboundAt: 0, lastOutboundAt: 0, coldStreak: 0, heldAt: 0, lastIdleTickAt: 0 };
}

// 情绪整体是一份共享心情（bridge 的 emotionKeyOf 默认把全部会话映射到 self）；
// 但「连续给谁发没回音」必须按会话分开记，否则给 A 发没回会连累给 B 也不发。
// 所以：记录键固定用共享键，计数落在 outreachByPeer[peerKey] 里。
export const SHARED_EMOTION_KEY = "self";

/**
 * 指数退避：第 n 次主动发起没回音后，下次主动发起前要等多久。
 * n=0 → 0；n=1 → base；n=2 → 2*base；…… 钳在 maxBackoffMs，**永不返回无穷**。
 * 这是「两不误」的核心：第一次没回就明显收敛，但不像硬阈值那样彻底封死。
 */
export function outreachBackoffMs(streak, oc = EMOTION_DEFAULTS.outreach) {
  const n = Math.max(0, Math.floor(Number(streak) || 0));
  if (n <= 0) return 0;
  const base = Math.max(1000, Number(oc.baseBackoffMs) || EMOTION_DEFAULTS.outreach.baseBackoffMs);
  const cap = Math.max(base, Number(oc.maxBackoffMs) || EMOTION_DEFAULTS.outreach.maxBackoffMs);
  return Math.min(cap, base * Math.pow(2, Math.min(8, n - 1)));
}

/**
 * 「被冷落」注记：直接拼进情绪行，绕过主情绪/表现模式的高阈值。
 * 只在「她主动发起过、且对方还没回音、且已过了合理回复时间」时出现。
 * 纯文本、不拦任何消息，所以永远不会误伤回复；对方一来消息立刻消失。
 */
export function buildOutreachNote(st, oc = EMOTION_DEFAULTS.outreach, now = Date.now()) {
  if (!st || Number(st.coldStreak || 0) <= 0) return "";
  const lastOut = Number(st.lastOutboundAt || 0);
  const lastIn = Number(st.lastInboundAt || 0);
  if (!lastOut || lastIn > lastOut) return "";
  const noReply = Number(oc.noReplyMs) || EMOTION_DEFAULTS.outreach.noReplyMs;
  if (now - lastOut < noReply) return "";
  if (Number(st.coldStreak) >= 2) {
    return "【被冷落】连着几次主动找人都没有回音，心里有点落寞，这会儿不太想再主动开口；对方来了再慢慢暖回来，别演苦情，也不必说出来。";
  }
  return "【被冷落】刚主动找过人，还没等到回音，有点讪讪的；先别急着再凑上去，也不用说出来。";
}

/** 取（或建）某个会话的被冷落状态，并补齐缺失字段。 */
export function peerOutreach(rec, peerKey) {
  if (!rec.outreachByPeer || typeof rec.outreachByPeer !== "object") rec.outreachByPeer = {};
  const pk = String(peerKey || "?");
  const d = defaultOutreach();
  let st = rec.outreachByPeer[pk];
  if (!st || typeof st !== "object") { st = d; rec.outreachByPeer[pk] = st; }
  else for (const k of Object.keys(d)) if (typeof st[k] !== "number") st[k] = d[k];
  return st;
}

/**
 * 补齐情绪记录的缺字段：旧存档没有新增维度（lonely/disappointed/content/irritated）
 * 或没有 outreach 字段时，按基线/默认补全，避免 decay/merge 算到 NaN。
 * 在 load() 和 mergeInto() 入口调用一次即可。
 */
export function ensureEmotionShape(rec, ecfg) {
  if (!rec || typeof rec !== 'object') return;
  if (!rec.emotions || typeof rec.emotions !== 'object') rec.emotions = {};
  for (const key of EMOTION_KEYS) {
    const v = Number(rec.emotions[key]);
    if (!Number.isFinite(v)) rec.emotions[key] = Number(ecfg.baseline[key]) || 0;
  }
  if (!rec.outreachByPeer || typeof rec.outreachByPeer !== "object") {
    rec.outreachByPeer = {};
    // 兼容旧存档：单份 outreach 迁进共享桶，升级不丢状态。
    if (rec.outreach && typeof rec.outreach === "object") rec.outreachByPeer[SHARED_EMOTION_KEY] = rec.outreach;
  }
  if (rec.outreach) delete rec.outreach;
}

/**
 * 按半衰期把每种情绪拉回基线；就地修改并推进 updatedAt。
 * 重复调用是幂等的：已经推进过的时间不会再次衰减。
 */
export const EMOTION_EVENTS = Object.freeze({
  attack: {
    label: '被攻击',
    delta: { anger: 28, joy: -7, affection: -6, sadness: 6 }
  },
  attack_dirty: {
    label: '被脏话攻击',
    delta: { anger: 34, joy: -10, affection: -10, sadness: 8 }
  },
  hurt_owner: {
    label: '被老大伤到',
    delta: { anger: 20, sadness: 18, joy: -8, affection: -8 }
  },
  apology: {
    label: '被道歉',
    delta: { anger: -14, sadness: -4, affection: 5 }
  },
  // 被哄（2026-11-19 补）：她说"难受"、老大来一句"抱抱别哭"时，光涨好感不解难过，
  // 就会演出「越哄越委屈」的假账。被哄要能把难过真往下压。
  comfort: {
    label: '被哄',
    delta: { sadness: -12, anxiety: -8, lonely: -6, anger: -5, affection: 6 }
  },
  praise: {
    label: '被夸',
    delta: { joy: 10, shyness: 5, affection: 5 }
  },
  affection: {
    label: '被亲近',
    delta: { affection: 10, shyness: 6, joy: 4, playfulness: 3 }
  },
  laughter: {
    label: '聊得好笑',
    delta: { joy: 6, playfulness: 5 }
  },
  worry: {
    label: '对方情绪不好',
    delta: { anxiety: 6, affection: 4, joy: -2 }
  },
  tease: {
    label: '被逗',
    delta: { playfulness: 6, joy: 2, anger: 2 }
  },
  // 2026-11-28 落幕（先不聊了 / 我下了 / 再见了 / 我先走了）：**只记一点点落寞，不当成被抛弃**。
  // 判据见 emotion-modulation-lib 的 detectFarewell（有归期/有事由 → 落幕）。
  // 为什么必须单独一档：以前这种正常收摊走的是 abandon_cling_hard（难过+48.3）+18 分钟冷淡期，
  // 老大一句「好了好了，我们先不聊了，要重启工具才能挂载」被判成"不要你了"。
  // +2 是"有点舍不得"，不是伤口：不豁免封顶、翻不动主导情绪，也永远不进冷淡期。
  farewell: {
    label: '先不聊了',
    delta: { sadness: 2 }
  },
  // 2026-11-19 老大定：他说「不要你了」时，反应跟关系走（负面拉开 / 陌生无所谓 / 朋友挽留 / 亲人舍不得）。
  // 四档分开记账，避免「仇人不要你」还涨一堆难过、或「老大不要你」还无所谓这种演不出来的账。
  abandon_detach: {
    label: '正好离开',
    delta: { affection: -12, anger: -4, content: 3 }
  },
  abandon_calm: {
    label: '他要我走',
    delta: { sadness: 4, disappointed: 2 }
  },
  abandon_cling: {
    label: '不想走',
    delta: { sadness: 18, anxiety: 6, lonely: 6 }
  },
  // 2026-11-20 提幅度（老大报「气得要走几天，她情绪还是乐观」）：
  // 原来是 sadness+20 → 过 ownerScale 1.15 后约 +23，基线 8→31，跨不过 primaryEmotion
  // 的难过阈值 45，所以主情绪仍被开心/安心占着，看着「乐观」。按人账本 personRec 拿满额，
  // 提到 +42（×1.15≈48）→ 8→56 稳过阈值，让「亲密的人要走」真能压过乐观底色。
  // 只加难过/失落/孤独、压开心；**不新增任何挽留台词**——情绪影响 ≠ 情感绑架（社区伦理红线）。
  abandon_cling_hard: {
    label: '舍不得',
    delta: { sadness: 42, anxiety: 12, lonely: 14, joy: -15, disappointed: 10 }
  },
  // 被敷衍：对方回得很短、没接话茬（"嗯""哦""好的"）。不是攻击，但像被冷处理，
  // 会悄悄涨一点失落、降一点亲近——和「被骂」不同，是更钝的、慢慢凉下去的那种。
  dismissive: {
    label: '被敷衍',
    delta: { disappointed: 8, affection: -5, joy: -2 }
  },
  // 2026-11-17：补三类日常互动（原表只覆盖夸/骂/亲近/敷衍，缺"被放在心上"和"被搁置"）。
  // 全部落在既有维度上（不新增维度），保证提示词演得出来——历史教训是加了演不出的维度等于白加。
  missed: {
    label: '被惦记',
    delta: { content: 6, joy: 4, affection: 3 }
  },
  remembered: {
    label: '被记住',
    delta: { content: 5, affection: 5, joy: 3 }
  },
  busy_dismiss: {
    label: '在忙没空理',
    delta: { disappointed: 7, lonely: 5 }
  }
});

/**
 * 昼夜节律：一天 24 小时各自的「困倦水位」（0~100）。
 *
 * 为什么必须有它：情绪事件表里没有任何一件事会加 fatigue（被骂只会让她生气，
 * 不会让她困），所以光靠事件驱动，困倦永远是基线那点值，「困了不想说话」
 * 就永远触发不了。人的困意主要来自时间，不来自对话内容 —— 这是唯一合理的来源。
 *
 * 形状（2026-10-30 老大二次定稿，口径：**凌晨 2 点左右就是她最疲惫的时点**，不是"从 2 点开始犯困"）：
 *   23 点 46 → 0 点 50：晚上照常能聊，这个点不该"该睡了"；
 *   1 点 68：开始压线（reluctance 阈值 70 在 1 点过几分钟后才跨，1 点前不会）；
 *   2 点 94：全曲线峰值 —— 这才是"疲惫时间"，这个点她该睡了；
 *   3 点后才往下走，但整夜（3~7 点）仍在 76 以上，中途叫醒是懵的；
 *   上午回血慢（8 点 66、10 点 40），中午到下午最精神（14~15 点 19）。
 * 旧版是 23 点 82、3~4 点 97 —— 等于晚上 11 点就困得不想接话，跟"熬夜鱼"的人格打架。
 */
export const CIRCADIAN_FATIGUE = Object.freeze([
  50, 68, 94, 93, 90, 86, // 0-5 点：2 点见顶（该睡了），3 点后缓慢回落但整夜都懵
  82, 76, 66, 54, 40, 30, // 6-11 点：天亮才睡，上午回血慢，11 点才缓过来
  24, 21, 19, 19, 21, 23, // 12-17 点：白天最精神（14~15 点最低）
  25, 28, 32, 36, 41, 46  // 18-23 点：入夜只轻微爬，23 点仍在"能聊"区间
]);

/**
 * 当前时刻的困倦水位（按小时 + 分钟线性插值，避免整点跳变）。
 * 返回 null 表示关掉了生物钟：此时 fatigue 只由事件驱动。
 */
export function circadianFatigueTarget(now = Date.now(), cfg = null) {
  const ecfg = cfg || resolveEmotionConfig({});
  if (ecfg.circadian && ecfg.circadian.enabled === false) return null;
  const table = Array.isArray(ecfg.circadian?.hours) && ecfg.circadian.hours.length === 24
    ? ecfg.circadian.hours
    : CIRCADIAN_FATIGUE;
  const d = new Date(now);
  const h = d.getHours();
  const frac = d.getMinutes() / 60;
  const a = Number(table[h] ?? CIRCADIAN_FATIGUE[h]);
  const b = Number(table[(h + 1) % 24] ?? CIRCADIAN_FATIGUE[(h + 1) % 24]);
  const value = a + (b - a) * frac;
  return Math.max(0, Math.min(100, value));
}

/**
 * 让困倦向当前的昼夜水位漂移。
 *
 * 刻意做成漂移而不是赋值：这样「聊嗨了暂时忘了困」仍然成立 —— 事件把 fatigue
 * 压下去之后，它会按同样的方式慢慢往水位爬回来，而不是下一秒就被时间改回去。
 * 反之亦然：白天补觉/很兴奋时 fatigue 可以低于水位。
 *
 * 幂等：同一分钟内重复调用不产生额外漂移（用 circadianAt 锚定，和整条时间线的
 * 惰性衰减一个口径），所以读多遍快照不会把她越读越困。
 *
 * @returns {boolean} 是否真的改变了 fatigue
 */
export function applyCircadianFatigue(rec, cfg, now = Date.now()) {
  const ecfg = cfg || resolveEmotionConfig({});
  const target = circadianFatigueTarget(now, ecfg);
  if (target == null || !rec || !rec.emotions) return false;
  const last = Number(rec.circadianAt || rec.updatedAt || now);
  const elapsed = now - last;
  if (!(elapsed >= 60000)) return false; // 含 NaN 保护
  const base = Number(ecfg.baseline?.fatigue ?? 25);
  const cur = Number.isFinite(Number(rec.emotions.fatigue)) ? Number(rec.emotions.fatigue) : base;
  // 每 windowMs（默认 20 分钟）向水位抹平 pull 比例的差距 —— 够快能在一夜之间
  // 爬到困，又不会一瞬间跳变。用指数形式算，多段累计不会超调。
  const scale = Number(ecfg.decayScale) || 1;
  const stepUnits = Math.min(6, elapsed / (Number(ecfg.circadian?.windowMs) || 20 * 60 * 1000));
  const k = 1 - Math.pow(Math.max(0, 1 - Number(ecfg.circadian?.pull ?? 0.4) * scale), stepUnits);
  const next = cur + (target - cur) * k;
  rec.circadianAt = now;
  if (Math.abs(next - cur) < 0.5) return false;
  rec.emotions.fatigue = Math.max(0, Math.min(100, next));
  rec.updatedAt = now;
  return true;
}

// ── 2026-12-16：从 emotion-fatigue.js 搬来的纯段 ─────────────────────
// 搬因：fatigue 849 行越过 file-cap 800 线（arch-gate 判巨型文件）。
// 只搬不依赖 fatigue 内部函数的段（TEMPER_AXES/POSITIVE_AXES 仍被 applyEmotionEvent 用，未动），
// fatigue 里保留同名 re-export，对外 API 一字未改。

export function localDayKey(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}


/**
 * 聊天时的困倦下限（2026-11-16 老大拍板「保留一点困意」）。
 *
 * 旧版下限固定 10：一直聊就一直被压回 10，凌晨三点也「聊嗨了不困」——像永动机。
 * 现在下限跟着昼夜水位走：
 *   白天水位 ~20 → 下限仍是 10（聊嗨了确实不困）；
 *   深夜水位 ~94 → 下限 ≈ 33，聊得再投入也还剩一点困意，停下来后由作息接管。
 */
export function chatFatigueFloor(ecfg, now = Date.now()) {
  const cb = ecfg?.chatBoost;
  const base = Number(cb?.floorFatigue ?? 10);
  const target = circadianFatigueTarget(now, ecfg);
  if (target == null) return base;
  const ratio = Number.isFinite(Number(cb?.nightFloorRatio)) ? Number(cb.nightFloorRatio) : 0.35;
  return Math.min(100, Math.max(base, target * ratio));
}

/**
 * 越聊越嗨：一次互动把困倦压下去、把精神抬起来。
 *
 * 设计定位（2026-10-30 老大定调）：
 *   昼夜曲线只是「空闲时的作息锚点」，不是硬约束。聊得投入可以暂时离开它 ——
 *   凌晨两点也能因为聊嗨了而精神抖擞；只要对话停了，曲线会在几分钟内把她
 *   重新拉回「该困的时点」。这正是「像人」的地方。
 *
 * 所以本函数只负责「往下调 fatigue、往上抬 joy/playfulness」，至于之后怎么
 * 漂回作息，归 applyCircadianFatigue 管，二者不冲突。连击（streak）、环境
 * 折减（envScale）、情绪正性（posFactor）都由调用方算好传进来，本函数保持纯。
 *
 * @param {object} rec  情绪记录（会就地修改）
 * @param {object} ecfg 已解析的情绪配置
 * @param {object} [opts]
 *   streak    {number} 当前连击数（>=1），越大越嗨
 *   envScale  {number} 环境折减：群聊无人点名 < 普通 < 老大（沿用 applyEmotionEvent 口径）
 *   posFactor {number} 情绪正性 0~1：正在生气/伤心/不安时聊天不会嗨，反而更累
 *   now       {number}
 * @returns {{applied:Object, mag:number}|null} 无变化返回 null
 */
export function applyChatBoost(rec, ecfg, opts = {}) {
  const cb = ecfg?.chatBoost;
  if (!cb || cb.enabled === false || !rec || !rec.emotions) return null;
  const now = Number(opts.now) || Date.now();
  const streak = Math.max(1, Math.min(Number(cb.maxStreak || 5), Number.isFinite(Number(opts.streak)) ? Number(opts.streak) : 1));
  const envScale = Number.isFinite(Number(opts.envScale)) ? Number(opts.envScale) : 1;
  const posFactor = Math.max(0, Math.min(1, Number.isFinite(Number(opts.posFactor)) ? Number(opts.posFactor) : 1));
  const mag = streak * envScale * posFactor;
  if (!(mag > 0.01)) return null;

  const e = rec.emotions;
  const fatigueCut = Number(cb.fatigueCut || 7);
  const joyAdd = Number(cb.joyAdd || 3);
  const playAdd = Number(cb.playfulnessAdd || 3);
  const floor = chatFatigueFloor(ecfg, now);
  const applied = {};

  // 困倦：只往下压、不往上抬。下限可能高于当前值（深夜水位把 floor 抬到 30+），
  // 那时说明她已经比「聊天下限」更清醒（刚睡醒/白天），保持原值即可，绝不能把她聊得更困。
  const cur = Number(e.fatigue);
  const newFatigue = cur <= floor ? cur : Math.max(floor, cur - fatigueCut * mag);
  const fReal = round1(newFatigue - Number(e.fatigue));
  if (Number.isFinite(fReal) && Math.abs(fReal) >= 0.05) {
    e.fatigue = newFatigue;
    applied.fatigue = fReal;
  }
  const bump = (key, raw) => {
    const amt = round1(Number(raw) || 0);
    if (!amt) return;
    const before = Number(e[key]);
    const after = clamp01to100(before + amt);
    const real = round1(after - before);
    if (Number.isFinite(real) && Math.abs(real) >= 0.05) {
      e[key] = after;
      applied[key] = real;
    }
  };
  // 软上限：越接近 80 增益越小，避免「聊着聊着就永远特别开心」。
  bump('joy', softGain(e.joy, joyAdd * mag));
  bump('playfulness', softGain(e.playfulness, playAdd * mag));

  rec.lastCause = '越聊越精神（聊嗨了）';
  rec.lastEventAt = now;
  rec.lastEventType = 'chatBoost';
  // 聊嗨的起因也按维度记：joy/playfulness/fatigue 各自带上，主导情绪展示时取自己的。
  if (!rec.lastCauseByKey) rec.lastCauseByKey = {};
  for (const k of Object.keys(applied)) {
    rec.lastCauseByKey[k] = { cause: rec.lastCause, at: now, delta: applied[k] };
  }
  if (Array.isArray(rec.history)) {
    rec.history = [...rec.history, { at: now, type: 'chatBoost', cause: rec.lastCause, delta: applied }].slice(-MAX_HISTORY);
  }
  return { applied, mag };
}

export function normalizeText(text) {
  // 剥段首引用块（单一真源在 roast-lib）：引用里是被引用者的旧话，常是机器人自己
  // 说过的（"你俩对线"）。不剥则会把它当当前发言者的话 → 误判 attack 扣分。
  // 2026-11-18 白衣事件：两句话正文只是"不准"/"非法经营跟我走一趟"，攻击词全在引用里。
  return stripLeadingQuote(text)
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/@\S+/g, ' ')
    .replace(/\s+/g, '');
}

export function intensityWord(score) {
  if (score >= 80) return '很';
  if (score >= 65) return '挺';
  if (score >= 50) return '有点';
  return '稍微';
}

export const MODE_LABELS = {
  撒娇: '想撒娇',
  犯贱: '有点犯贱',
  好奇: '有点好奇',
  委屈: '有点委屈',
  冷淡: '不太想热络',
  想收尾: '有点想收尾',
  落寞: '有点落寞',
  安心: '挺安心',
  烦躁: '有点烦躁'
};
