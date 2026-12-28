#!/usr/bin/env node
/**
 * journal-recall-policy.mjs —— 动态召回门槛（学习 krutziy/dsh-memory v0.8 的 domain/recall-policy.js）
 *
 * 定位：纯函数、零依赖、只读。不碰 shared-journal 流水、不碰四态账本、不改注入链、不重启。
 * 只做「给定候选分数后的软门槛 + 软排序」，不做语义裁决（语义冲突仍归 memory-consolidate-lib.js）。
 *
 * 移植自开源项目的可测量公式（每个参数可测、可回滚）：
 *   freshness = exp(-ageDays / τ_level)                     分层遗忘，越久越接近 0
 *   required  = base + strictness × (1 - freshness)         越久门槛越高，clamp 到 maxRequired
 *   effective = sim + importanceBoost + rehearsalBoost + confidenceBoost
 *   pass      = effective >= required
 *   rank      = sim×(0.5+0.5×freshness) + 0.15×importance + 0.10×rehearsal + 0.05×confidence
 *
 * 复述分类 A-E（本项目学到的核心）：A 被动曝光只记 exposureCount、不计入 boost，
 * 防「自动注入 → 当成复述 → 更容易被召回 → 再注入」的自我强化循环。
 *
 * 边界：sim 由调用方给出（向量/字面/子串皆可），本模块不自行检索；
 * age 锚点优先 anchorTs → lastSeen → validFrom（内容发生时间，不是整理写入时间）。
 *
 * 两条评估项的决策留痕（2026-12-11 真实流水探测）：
 *   ④ 冷档摘要入口 = 不做。冷档仅 23 分片 / 166KB gz / 643KB 原文，全量解压 94.8ms；
 *      摘要入口省几十毫秒，却要改 rotation 写侧 + index schema，收益 < 成本与风险。
 *   ⑤ 字面同义词表 = 不做。真实流水测「电话」扩展捞回 25 条，全是「手机开免打扰/充电宝」
 *      这类含词但无关的噪声；语义死角真要解决得上 embedding，违背本机零依赖自持优势。
 */

const DAY = 86400000;
const LN_11 = Math.log(11);
const clamp01 = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; };

/** 默认参数：与开源项目 README / MEMORY-FLOW.md 一致，可被 options 覆盖。 */
export const RECALL_DEFAULTS = Object.freeze({
  baseMinScore: 0.42,
  toolBaseMinScore: 0.30,
  strictness: 0.35,
  toolStrictness: 0.20,
  maxRequired: 0.90,
  weightImportance: 0.20,
  weightRehearsal: 0.15,
  weightConfidence: 0.10,
  decayTauDays: Object.freeze({ 0: 7, 1: 30, 2: 180, 3: 365 }),
  rehearsalTauDays: 90,
  rehearsalMaxEvents: 20,
});

/** A 被动曝光 = 0（只记不强化）；B 主动检索 / C 自然复述 / D 确认 / E 纠正按权重。 */
export const REHEARSAL_WEIGHT = Object.freeze({ A: 0, B: 1.0, C: 1.5, D: 2.0, E: 1.0 });

/** 记忆年龄（天）：内容时间锚点优先，缺字段用 fallback（默认 now → 年龄 0）。 */
export function ageDays(now, hit, fallback = 0) {
  const a = Number(now);
  const anchor = Number(hit?.anchorTs) || Number(hit?.lastSeen) || Number(hit?.validFrom) || Number(fallback) || 0;
  // 无有效锚点（坏值 / 0 / 1970）视为「刚发生」，不能算出两万天年龄。
  if (!Number.isFinite(a) || !(anchor > 0)) return 0;
  return Math.max(0, (a - anchor) / DAY);
}

/** 分层遗忘：freshness = exp(-age/τ)，τ 必须 > 0，否则回退 7 天。 */
export function freshness(age, tauDays) {
  const tau = Number(tauDays) > 0 ? Number(tauDays) : 7;
  return Math.exp(-Math.max(0, Number(age) || 0) / tau);
}

/** 动态门槛：required = base + strictness×(1-freshness)，clamp 到 [base, max]。 */
export function requiredScore({ baseMinScore, strictness, freshness: fresh, maxRequired } = {}) {
  const base = clamp01(baseMinScore ?? RECALL_DEFAULTS.baseMinScore);
  const strict = Number.isFinite(Number(strictness)) ? Number(strictness) : RECALL_DEFAULTS.strictness;
  const max = Number.isFinite(Number(maxRequired)) ? Number(maxRequired) : RECALL_DEFAULTS.maxRequired;
  const value = base + strict * (1 - clamp01(fresh));
  return Math.min(max, Math.max(base, value));
}

/**
 * 有效复述：Σ 分类权重 × exp(-(now-at)/τ)，A 类权重 0 自动不计。
 * 只取最近 maxEvents 条；缺 kind / 未知 kind / 坏 at 一律跳过（脏数据不崩）。
 * exposureCount 单独累计 A 类，供观测「曝光 vs 主动复述」比例，但不参与 boost。
 */
export function effectiveRehearsal(events, now, { tauDays, maxEvents } = {}) {
  const list = Array.isArray(events) ? events : [];
  const tau = Number(tauDays) > 0 ? Number(tauDays) : RECALL_DEFAULTS.rehearsalTauDays;
  const cap = Number(maxEvents) > 0 ? Number(maxEvents) : RECALL_DEFAULTS.rehearsalMaxEvents;
  // 关键：先把 A 类剥出来单独计数，再对「有效复述」取最近 cap 条。
  // 若先 slice 再过滤，大量被动曝光会把 B/C/D/E 挤出窗口 —— 那等于变相自我强化。
  let exposureCount = 0;
  const boosterEvents = [];
  for (const ev of list) {
    const kind = String(ev?.kind || '').toUpperCase();
    if (kind === 'A') { exposureCount++; continue; }
    boosterEvents.push(ev);
  }
  let hits = 0;
  for (const ev of boosterEvents.slice(-cap)) {
    const w = REHEARSAL_WEIGHT[String(ev?.kind || '').toUpperCase()];
    const at = Number(ev?.at);
    if (!w || !Number.isFinite(at)) continue;
    hits += w * Math.exp(-Math.max(0, Number(now) - at) / (tau * DAY));
  }
  return { hits, exposureCount };
}

/** 复述补偿：对数增长、封顶 1，避免高频复述无限抬高。 */
export function rehearsalBoost(hits, weight = RECALL_DEFAULTS.weightRehearsal) {
  return Number(weight) * Math.min(1, Math.log1p(Math.max(0, Number(hits) || 0)) / LN_11);
}

/**
 * 给一条候选算动态门控与排序分。
 * hit: { score(sim), level, importance, confidence, anchorTs/lastSeen/validFrom, accessEvents }
 * options: mode='auto'|'tool', 以及 RECALL_DEFAULTS 任一覆盖项
 */
export function evaluateHit(hit, options = {}, now = Date.now()) {
  const p = { ...RECALL_DEFAULTS, ...(options || {}) };
  const mode = options?.mode === 'tool' ? 'tool' : 'auto';
  const level = Number(hit?.level) || 0;
  const tau = (p.decayTauDays && Number(p.decayTauDays[level]) > 0) ? Number(p.decayTauDays[level]) : 7;
  const age = ageDays(now, hit);
  const fresh = freshness(age, tau);
  const baseMinScore = mode === 'tool' ? p.toolBaseMinScore : p.baseMinScore;
  const strictness = mode === 'tool' ? p.toolStrictness : p.strictness;
  const required = requiredScore({ baseMinScore, strictness, freshness: fresh, maxRequired: p.maxRequired });
  const importance = clamp01(hit?.importance ?? 0.5);
  const confidence = clamp01(hit?.confidence ?? 0.5);
  const { hits, exposureCount } = effectiveRehearsal(hit?.accessEvents, now, p);
  const reh = rehearsalBoost(hits, p.weightRehearsal);
  const sim = clamp01(hit?.score);
  const effective = sim + p.weightImportance * (importance - 0.5) + reh + p.weightConfidence * (confidence - 0.5);
  const rank = sim * (0.5 + 0.5 * fresh) + 0.15 * importance + 0.10 * reh + 0.05 * confidence;
  return {
    ...hit,
    ageDays: Number(age.toFixed(3)),
    freshness: Number(fresh.toFixed(4)),
    requiredScore: Number(required.toFixed(4)),
    effectiveScore: Number(effective.toFixed(4)),
    rankScore: Number(rank.toFixed(4)),
    rehearsalHits: Number(hits.toFixed(4)),
    exposureCount,
    relevanceGatePassed: effective >= required,
    importance, confidence,
  };
}

/** 对候选排序 + 门控：返回 { pass（按 rank 降序）, dropped }。 */
export function rankHits(hits, options = {}, now = Date.now()) {
  const list = Array.isArray(hits) ? hits : [];
  const evaluated = list.map((h) => evaluateHit(h, options, now));
  return {
    pass: evaluated.filter((h) => h.relevanceGatePassed).sort((a, b) => b.rankScore - a.rankScore),
    dropped: evaluated.filter((h) => !h.relevanceGatePassed),
  };
}
