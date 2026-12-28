// 情绪自评层（2026-11-27）
//
// 为什么加这一层：原来「哪句话让哪种情绪涨多少」全靠 emotion-lib 的 EMOTION_EVENTS
// 词表 + 手调幅度，越补越细、永远补不完。这一层把归因交还给她自己：
// 回复末尾写一个不会发出去的 [[feel:...]] 标记，说明「这句话让我怎么变了、为什么」，
// 桥接在出站前解析、落到原有 12 维账本上。
//
// 分工不变：本层只负责「产生事件」；衰减、封顶、按人记账、性情沉淀仍归
// emotion-lib / emotion-people / disposition-lib，不另起一套账。
//
// 硬约束：
//   · 标记必须在出站前剥干净——宁可少一次自评，也不能让对方看到 [[feel:...]]。
//   · 所有增量都过 maxAbs / eventCap / 群聊折减，模型写 +99 也只会按上限记。
//   · 解析失败只记日志，绝不抛异常拖垮发送链路。

import { EMOTION_KEYS } from './emotion-lib.js';

export const APPRAISAL_DEFAULTS = Object.freeze({
  // 总开关。关掉后退回纯词表，行为与 2026-11-27 之前完全一致。
  enabled: true,
  // 是否在情绪提示里附「可以写自评标记」的说明。关掉后模型不会主动写。
  hint: true,
  // 单个维度单次最多涨/跌多少（再乘 ownerScale / groupScale）。
  maxAbs: 25,
  // 一条回复最多记几个维度（防止模型一口气写满 12 个）。
  maxDims: 3,
  // 小于这个幅度的增量视为噪声，直接丢。
  minAbs: 1,
  // 灰度开关：true = 关掉词表事件，情绪完全由模型自评驱动。
  // 默认 false，先并跑观察，确认自评稳定后再切。
  replaceRules: false
});

const HISTORY_MAX = 60;

// 模型可能写中文维度名，统一映射回内部键。
const LABEL_TO_KEY = Object.freeze({
  开心: 'joy', 高兴: 'joy',
  生气: 'anger', 愤怒: 'anger',
  伤心: 'sadness', 难过: 'sadness',
  不安: 'anxiety', 焦虑: 'anxiety',
  亲近: 'affection', 好感: 'affection',
  玩心: 'playfulness', 想闹: 'playfulness',
  害羞: 'shyness',
  困倦: 'fatigue', 累: 'fatigue',
  孤独: 'lonely',
  失落: 'disappointed',
  安心: 'content',
  烦躁: 'irritated'
});

function num(v, d) {
  return Number.isFinite(Number(v)) ? Number(v) : d;
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function clamp01to100(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return clamp(n, 0, 100);
}
function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

export function resolveAppraisalConfig(ecfg = {}) {
  const a = (ecfg && typeof ecfg.appraisal === 'object' && ecfg.appraisal) || {};
  return {
    enabled: a.enabled !== false,
    hint: a.hint !== false,
    maxAbs: clamp(num(a.maxAbs, APPRAISAL_DEFAULTS.maxAbs), 1, 60),
    maxDims: clamp(Math.floor(num(a.maxDims, APPRAISAL_DEFAULTS.maxDims)), 1, 6),
    minAbs: clamp(num(a.minAbs, APPRAISAL_DEFAULTS.minAbs), 0, 20),
    replaceRules: a.replaceRules === true
  };
}

/**
 * 拼给模型看的一行说明。只在情绪行已生成时追加，零额外调用。
 * 文案刻意写「触动了才写」：不要求每轮都记，避免变成机械填表。
 */
export function buildAppraisalHint(acfg) {
  if (!acfg || acfg.enabled === false || acfg.hint === false) return '';
  const dims = EMOTION_KEYS.join('/');
  return `【情绪自评】如果这一轮的话确实触动了你，回完后在最后另起一个隐藏标记：`
    + `[[feel:维度±幅度,维度±幅度|一句话原因]]。`
    + `维度只能用：${dims}；幅度 ${acfg.minAbs}~${acfg.maxAbs}，最多 ${acfg.maxDims} 个；`
    + `没波动就别写。标记不会发出去，只是让你记住自己为什么变成这样。`;
}

/**
 * 从一段回复里抽出 [[feel:...]] 标记。
 * @returns {{text:string, items:Array<{key:string,delta:number}>, cause:string}}
 *          text 是剥掉标记后的正文（无论解析成功与否，标记都不会留下）。
 */
export function parseAppraisalTag(text) {
  const src = String(text ?? '');
  const items = [];
  let cause = '';

  let cleaned = src.replace(/\[\[feel:([^\[\]|]{1,160})(?:\|([^\[\]]{0,80}))?\]\]/gi, (whole, body, why) => {
    if (!cause && why) cause = String(why).replace(/\s+/g, ' ').trim().slice(0, 60);
    const parts = String(body).split(/[,，;；、\s]+/).filter(Boolean);
    for (const part of parts) {
      const m = part.match(/^([a-zA-Z]+|[\u4e00-\u9fa5]{2,4})\s*[:：]?\s*([+-]?\d{1,2})$/);
      if (!m) continue;
      const rawKey = m[1];
      const key = EMOTION_KEYS.includes(rawKey) ? rawKey : LABEL_TO_KEY[rawKey];
      if (!key || !EMOTION_KEYS.includes(key)) continue;
      const delta = Number(m[2]);
      if (!Number.isFinite(delta) || delta === 0) continue;
      items.push({ key, delta });
    }
    return '';
  });

  // 兜底：写坏/没闭合的标记也不能让对方看到方括号。
  cleaned = cleaned.replace(/\[\[feel:[^\[\]]{0,200}\]\]/gi, '');
  cleaned = cleaned.replace(/\[\[feel:[^\s\[\]]*/gi, '');
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  // 去重同维度（保留绝对值最大的）并按幅度排序截断，防止模型写重复项。
  const merged = new Map();
  for (const it of items) {
    const prev = merged.get(it.key);
    if (!prev || Math.abs(it.delta) > Math.abs(prev.delta)) merged.set(it.key, it);
  }
  const ordered = [...merged.values()].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { text: cleaned, items: ordered, cause };
}

/**
 * 把自评增量落到一条情绪记录上（就地修改）。
 * 复用 emotion-lib 的口径：群聊折减 / 老大放大 / 单次封顶 / lastCauseByKey / history。
 * @returns {object} 实际应用的 {dim: delta}，没应用时为空对象
 */
export function applyAppraisalDeltas(rec, { items, cause } = {}, ecfg = {}, { now = Date.now(), isOwner = false, isGroup = false, directedAtSelf = true } = {}) {
  if (!rec || !rec.emotions || !Array.isArray(items) || !items.length) return {};
  const acfg = resolveAppraisalConfig(ecfg);
  if (!acfg.enabled) return {};
  const envScale = isGroup && !directedAtSelf ? num(ecfg.groupScale, 1) : (isOwner ? num(ecfg.ownerScale, 1) : 1);
  const cap = num(ecfg.eventCap, 0);
  const applied = {};
  for (const it of items.slice(0, acfg.maxDims)) {
    if (!it || !EMOTION_KEYS.includes(it.key)) continue;
    const abs = clamp(Math.abs(Number(it.delta) || 0), 0, acfg.maxAbs);
    if (abs < acfg.minAbs) continue;
    let amount = Math.sign(Number(it.delta)) * abs * envScale;
    if (cap > 0 && Math.abs(amount) > cap) amount = Math.sign(amount) * cap;
    amount = round1(amount);
    if (!amount) continue;
    rec.emotions[it.key] = round1(clamp01to100(Number(rec.emotions[it.key]) + amount));
    applied[it.key] = amount;
  }
  if (!Object.keys(applied).length) return {};
  const why = String(cause || '').trim().slice(0, 60) || '心里有点动静';
  rec.lastCause = why;
  rec.lastEventAt = now;
  rec.lastEventType = 'appraisal';
  if (!rec.lastCauseByKey || typeof rec.lastCauseByKey !== 'object') rec.lastCauseByKey = {};
  const ranked = Object.entries(applied).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const maxAbs = Math.abs(ranked[0]?.[1] || 0);
  for (const [key, amt] of ranked) {
    if (maxAbs > 0 && Math.abs(amt) < maxAbs * 0.5) continue;
    rec.lastCauseByKey[key] = { cause: why, at: now, delta: amt };
  }
  rec.history = [...(Array.isArray(rec.history) ? rec.history : []), {
    at: now,
    type: 'appraisal',
    cause: why,
    delta: applied
  }].slice(-HISTORY_MAX);
  return applied;
}
