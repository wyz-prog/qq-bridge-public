// 关系统筹层（2026-11-26）—— 「态度分」的唯一出口。
//
// ── 为什么要有这一层 ────────────────────────────────────────────────────────
// 她身上现在有三套跟「关系」有关的分数，各说各的：
//   ① 单轴好感账 state/affinity.json —— 只记「被夸/被骂」，是**负面事件账**（记仇）
//   ② 多轴账本 state/affinity-axes.json —— 信任/好感/尊重/兴奋/投入，是**关系现状**
//   ③ 亲密度曲线 —— 聊天量与熟络度，是**相处深度**
// 三者量纲不同、语义不同，以前各读各的：情绪调制读①、关系姿态读①、亲密度读①，
// 于是「她其实挺喜欢他」这件事永远体现不出来（①只涨在别人夸她时）。
//
// 统筹后的口径（**唯一**）：
//   · 态度分 = 记仇分与多轴综合的合成，**记仇优先**：
//     记仇分 < hostile（敌对线）→ 直接用记仇分，多轴洗不白真伤过她的人；
//     否则 → 0.6 × 多轴综合 + 0.4 × 记仇分（多轴是关系现状，权重更大）
//   · 多轴综合 = Affinity = 平均(信任, 好感)，1~10 → 0~100
//   · 亲密度仍是**副**：它只决定能聊多深，不决定喜不喜欢（老口径不变）
//   · 阶段（解冻/舒适区/秘密）只**放宽**行为：态度敌对/警惕时不给阶段指令
//
// 为什么要单开模块：态度分要同时喂给「关系姿态行」「情绪温度调制」「挽留策略」
// 「亲密度曲线」四处——四处各算一遍必然漂移（历史上就是这么打架的）。
// 这里出纯函数，各处只读不改。

export const RELATIONSHIP_DEFAULTS = Object.freeze({
  axesWeight: 0.6,     // 多轴综合权重（关系现状）
  grudgeWeight: 0.4,   // 记仇账权重（负面事件）
  warmOffset: 18
});

/**
 * 合成态度分。
 * @param {{grudgeScore?:number|null, axes?:{affection?:number,trust?:number}|null, thresholds?:object, weights?:object}} input
 * @returns {{score:number|null, source:'grudge'|'axes'|'mixed'|'none', reason:string, axesScore:number|null}}
 */
export function composeAttitudeScore(input = {}) {
  const th = {
    hostile: Number.isFinite(Number(input.thresholds?.hostile)) ? Number(input.thresholds.hostile) : 20,
    wary: Number.isFinite(Number(input.thresholds?.wary)) ? Number(input.thresholds.wary) : 40,
    base: Number.isFinite(Number(input.thresholds?.base)) ? Number(input.thresholds.base) : 60,
    warmOffset: Number.isFinite(Number(input.thresholds?.warmOffset)) ? Number(input.thresholds.warmOffset) : RELATIONSHIP_DEFAULTS.warmOffset
  };
  const w = {
    axes: Number.isFinite(Number(input.weights?.axesWeight)) ? Number(input.weights.axesWeight) : RELATIONSHIP_DEFAULTS.axesWeight,
    grudge: Number.isFinite(Number(input.weights?.grudgeWeight)) ? Number(input.weights.grudgeWeight) : RELATIONSHIP_DEFAULTS.grudgeWeight
  };
  // 注意：Number(null) === 0、Number('') === 0——直接把空值交给 Number 会把「没数据」
  // 当成 0 分记仇，等于给从没被记过账的人判敌对。必须显式挡掉空值（2026-11-27 修）。
  const numOf = (v) => (v === null || v === undefined || v === '') ? null
    : (Number.isFinite(Number(v)) ? Number(v) : null);
  const g = numOf(input.grudgeScore);
  const aff = numOf(input.axes?.affection);
  const trust = numOf(input.axes?.trust) ?? aff;

  // 多轴综合（Affinity = 平均(信任, 好感)）。
  // 2026-12-01 修「谁都讨厌」的根因之一：原来 1~10 直接 ×10 → 中位 50，
  // 而记仇账基线 60、喜欢线 78 是另一把尺子——两套刻度混用，warm 档永远判不出来。
  // 现在把五轴中位 5 对齐到记仇基线（默认 60），10→100、1→20（每级 8 分）。
  // 这样「信任+好感都到 7.25 以上」才够喜欢线，不会白送。
  const mid = (aff + (trust ?? aff)) / 2;
  const axesScore = aff === null ? null : Math.round(Math.max(0, Math.min(100, th.base + (mid - 5) * 8)) * 10) / 10;

  if (g !== null && g < th.hostile) {
    // 2026-12-01 修「谁都讨厌」根因之二：原来记仇 <20 一律讨厌、五轴一半权重全废。
    // 保留「记仇优先」的真意——伤得深（<0）或五轴也确实差（低于基线）时，仍由记仇账说了算；
    // 但记仇只是轻度失分、五轴现状正常的人，不再被一票压成讨厌，最高只到警惕档。
    if (axesScore !== null && g >= 0 && axesScore >= th.base) {
      const capped = Math.round(Math.min(th.wary - 1, Math.max(th.hostile,
        w.axes * axesScore + w.grudge * g)) * 10) / 10;
      return { score: capped, source: 'mixed-capped', axesScore,
        reason: `记仇分 ${g.toFixed(1)} 虽低于敌对线，但五轴现状 ${axesScore.toFixed(1)} 仍正常：压在警惕档 ${capped}，不冤成讨厌` };
    }
    return { score: g, source: 'grudge', axesScore, reason: `记仇分 ${g.toFixed(1)} < 敌对线 ${th.hostile}：态度由记仇账决定，多轴洗不白真伤过她的人` };
  }
  if (axesScore === null) {
    return { score: g, source: g === null ? 'none' : 'grudge', axesScore, reason: g === null ? '没有任何关系数据' : '没有多轴数据，沿用记仇分' };
  }
  if (g === null) {
    return { score: axesScore, source: 'axes', axesScore, reason: `只有多轴数据：综合 ${axesScore.toFixed(1)}` };
  }
  const score = Math.round((w.axes * axesScore + w.grudge * g) * 10) / 10;
  return { score, source: 'mixed', axesScore, reason: `多轴综合 ${axesScore.toFixed(1)}×${w.axes} + 记仇分 ${g.toFixed(1)}×${w.grudge}` };
}

/**
 * 阶段闸是否放行：**只放宽不收紧**。
 * 敌对/警惕时不给任何阶段指令（那会让「记着账的人」突然变得亲热，不真实）。
 */
export function stageGateOpen(stance) {
  return stance === 'warm' || stance === 'neutral' || stance === 'unknown';
}

/**
 * 给控制台/日志看的一行说明：态度分是谁给的、为什么。
 */
export function describeAttitude(composed, stance) {
  if (!composed || composed.score === null) return '态度分：无关系数据';
  return `态度分 ${composed.score}（来源 ${composed.source}｜${composed.reason}）｜档位 ${stance || 'unknown'}`;
}
