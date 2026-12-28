// src/impression-trait.js —— C10：印象带证据（2026-12-11）
//
// ## 社区依据（与 docs/自我进化系统重构方案-20261206.md 附 J 同源）
//   1. Sentipolis（MSP Lab 2026）：情绪与记忆要**打标签耦合**，标签必须能追溯。
//   2. Generative Agents（arXiv:2304.03442 §4.2 reflection）：反思产出的高层结论必须回指
//      原始经历（importance 由证据支撑），否则模型会越反思越像编的。
//   3. REMP（EMNLP 2026 findings）：四维探针里「记忆完整性」查的就是结论有没有出处。
//   4. PsyMem（TACL 2026）：心理指标要带置信度，低置信项不进入对外表述。
//   → 落地成最小结构：每条印象 = { text, evidence, at, conf }，没有出处/置信太低的就不注入。
//
// ## 字段语义
//   text     一句话印象（≤50 字）
//   evidence 支撑这条印象的原文或出处（≤120 字；空串 = 没留证）
//   at       记下 / 最后确认这条印象的时间戳
//   conf     0..3：3 = 有原文证据或人工确认；2 = 对话中直接记下（默认）；1 = 推测；0 = 存疑
//
// ## 老数据兼容（方案要求「11 条平滑迁移」）
//   旧数据是字符串数组 → 一律视为 { text:串, evidence:'', at:该条 lastSeenAt, conf:3 }。
//   conf=3 保证迁移后注入内容与改动前完全一致，不需要单独跑迁移脚本。
//
// ## 注入口径（C10 完成标准）
//   只渲染 conf ≥ 2 的条目；每人正文合计 ≤ 60 字，超出截断加省略号。
//   conf < 2 的条目仍留在库里（可被后续证据升级），只是不进提示词。

import { truncateText } from './md-to-plain.js';

export const TRAIT_CONF_MIN = 2;
export const TRAIT_MAX = 10;
export const TRAIT_TEXT_MAX = 50;
export const TRAIT_EVIDENCE_MAX = 120;
export const TRAIT_INJECT_MAX = 60;

/** 置信度夹到 0..3；非数字用 fallback（缺省 2 = 对话中直接记下）。 */
export function clampConf(value, fallback = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(3, Math.round(n)));
}

/** 合法印象文本：去空白后按上限截断；空串返回 ''。 */
export function cleanTraitText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, TRAIT_TEXT_MAX);
}

export function cleanEvidence(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, TRAIT_EVIDENCE_MAX);
}

/** 任一条旧/新形态 → 统一对象；无效返回 null。 */
export function toTrait(t, fallbackAt = 0) {
  if (typeof t === 'string') {
    const text = cleanTraitText(t);
    if (!text) return null;
    // 旧字符串：迁移口径固定 conf=3，保证注入行为不变。
    return { text, evidence: '', at: Number(fallbackAt) || 0, conf: 3 };
  }
  if (!t || typeof t !== 'object') return null;
  const text = cleanTraitText(t.text);
  if (!text) return null;
  return {
    text,
    evidence: cleanEvidence(t.evidence),
    at: Number(t.at) || Number(fallbackAt) || 0,
    conf: clampConf(t.conf, 2)
  };
}

/**
 * 归一化整个 traits 数组：字符串迁移成对象、按 text 去重（conf 取高、证据取非空最新）、
 * 只保留最近 TRAIT_MAX 条。任何输入都不抛。
 */
export function normalizeTraits(list, fallbackAt = 0) {
  if (!Array.isArray(list)) return [];
  const byText = new Map();
  for (const raw of list) {
    const t = toTrait(raw, fallbackAt);
    if (!t) continue;
    const prev = byText.get(t.text);
    if (!prev) { byText.set(t.text, t); continue; }
    byText.set(t.text, {
      text: t.text,
      evidence: t.evidence || prev.evidence,
      at: Math.max(prev.at, t.at),
      conf: Math.max(prev.conf, t.conf)
    });
  }
  const out = [...byText.values()];
  if (out.length > TRAIT_MAX) {
    // 先淘汰最久没被确认的；同时间保留置信度高的。
    out.sort((a, b) => (a.at - b.at) || (a.conf - b.conf));
    return out.slice(-TRAIT_MAX);
  }
  return out;
}

/**
 * 写入一条印象：同文更新（conf 取高、证据补空），否则追加。
 * @param {Array} traits 现有 traits（可为旧字符串数组）
 * @param {{text:string, evidence?:string, at?:number, conf?:number}} entry
 * @returns {Array} 归一化后的新数组
 */
export function upsertTrait(traits, entry, fallbackAt = Date.now()) {
  const now = Number(entry?.at) || Date.now();
  const text = cleanTraitText(entry?.text);
  const list = normalizeTraits(traits, fallbackAt);
  if (!text) return list;
  const evidence = cleanEvidence(entry?.evidence);
  const idx = list.findIndex((t) => t.text === text);
  if (idx >= 0) {
    const prev = list[idx];
    list[idx] = {
      text,
      evidence: evidence || prev.evidence,
      at: now,
      // 证据补上时置信度至少升到 3；否则取两者较高，绝不因为重复记录而降级。
      conf: evidence ? Math.max(3, prev.conf) : Math.max(clampConf(entry?.conf, 2), prev.conf)
    };
  } else {
    list.push({
      text,
      evidence,
      at: now,
      conf: evidence ? Math.max(3, clampConf(entry?.conf, 3)) : clampConf(entry?.conf, 2)
    });
  }
  return normalizeTraits(list, now);
}

/** 单条取文本（渲染/对齐用）。 */
export function traitText(t) {
  if (typeof t === 'string') return t;
  return String(t?.text ?? '');
}

/**
 * 加载 social-v2 时的整体迁移：旧字符串 traits → 对象（conf=3、evidence=''）。
 * bridge 只留一行调用，把「清洗 + 迁移 + 计数」都放在模块里（bridge 行数只许降不许涨）。
 * @returns {{map:Object, migrated:number}}
 */
export function normalizeImpressionMap(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const map = {};
  let migrated = 0;
  for (const [k, v] of Object.entries(src)) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (Array.isArray(v.traits) && v.traits.some((t) => typeof t === 'string')) migrated += 1;
    map[k] = { ...v, traits: normalizeTraits(v.traits, v.lastSeenAt) };
  }
  return { map, migrated };
}

/** 人工编辑：逗号分隔的文本 → 对象数组（人工确认按 conf=3）。 */
export function splitTraitText(text, at = Date.now()) {
  return normalizeTraits(String(text ?? '').split(/[,，、]/).map((s) => s.trim()).filter(Boolean).slice(0, 20), at);
}

/** 可注入的文本（conf ≥ 2）。 */
export function visibleTraitTexts(list) {
  if (!Array.isArray(list)) return [];
  return normalizeTraits(list).filter((t) => t.conf >= TRAIT_CONF_MIN).map((t) => t.text);
}

/** 注入用的一行正文：可注入条目用「、」拼接，超长截断并加省略号；无内容返回 ''。 */
export function renderTraitLine(list, max = TRAIT_INJECT_MAX) {
  const texts = visibleTraitTexts(list);
  if (!texts.length) return '';
  const joined = texts.join('、');
  const limit = Math.max(1, Number(max) || TRAIT_INJECT_MAX);
  if (joined.length <= limit) return joined;
  return `${truncateText(joined, limit - 1)}…`;
}
