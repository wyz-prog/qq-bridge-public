// 亲密度增长曲线（2026-11-19 老大拍板：好感为主、正负双向、越往后越难生）。
//
// ── 为什么单独成模块 ─────────────────────────────────────────────────────────
// 旧的算分是「聊天量线性堆 + 好感无条件加分」：
//   · 聊天量 10 条就满 25 分 → 交朋友容易、深交也一样容易，没有「越往后越难」；
//   · 好感 s/2.5 对正分、负分都加（但好感下限卡 0，负分那半边其实是死代码）
//     → 一个天天骂她的人，靠聊天照样把亲密度刷上去，不真实。
// 老大要的是「按真实的人做」：正面好感才加亲密度、负面好感真扣、好感达标
// 才解锁高档、聊天边际递减（交朋友快、交真朋友难）。
//
// ── 借鉴的成熟模型（2026-11-19 查社区，未引入任何外部代码，只借鉴思路）──────
// ① DSN 亲和度动力学：饱和曲线（接近下一档门槛时增长放缓）+ 正负不对称
//    （增长边际递减、伤害线性——信任破裂在任何深度都同样痛）；
// ② ChronoRomancer：指数递增门槛 + 破阶 gate（达标+条件才能升档）；
// ③ discord-bot affection：stage gating + hysteresis 缓冲带。
//
// ── 设计铁律（别改坏）───────────────────────────────────────────────────────
// 1. 纯函数、零副作用：只读入参，不碰存储/配置对象/文件。
// 2. 失败降级：任何非法入参返回安全值（0 / 原分），绝不抛错击穿调用方 try/catch。
// 3. 不解构入参：传 null 时解构在参数绑定阶段抛错、击穿 try/catch（11-19 实测踩过）。
// 4. 兼容未记账：affinityScore=null（从没打过账）→ 好感项给 0、不 gate，
//    与历史行为一致；只有「有账本且好感低」的人才被压档——骂她的人才该被压。
// 5. 家人豁免：owner（老大）不受好感 gate 限制，否则 owner 私聊会因账本波动掉档。
// 6. 文案不开放配置：本模块只产出数值，态度/语气文案仍由既有模块负责。

// 曲线参数默认值（config.json socialV2.intimacyCurve 可覆盖，非法值回落这里）
export const CURVE_DEFAULTS = Object.freeze({
  talkMax: 25,              // 每侧聊天量的分数上限（peer/self 各 25，与旧契约一致）
  talkK: 8,                 // 饱和系数：第 8 条约到 63%，第 24 条约到 95%
  affinityMax: 40,          // 正面好感给的亲密度上限
  affinityMin: -30,         // 负面好感扣的亲密度下限
  affinityPositiveRate: 0.8,// 正面斜率：(s-base)×0.8，s=100→32
  affinityNegativeRate: 0.75,// 负面斜率：(s-wary)×0.75，s=0→-30
  gateMinScore: 60,         // 好感达标线（=affinity base）；低于此且有账本→压档
  gateFloor: 47             // 未达标时的亲密度封顶（familiar 上沿，进不了 close）
});

/** 把 config.json 的 socialV2.intimacyCurve 合到默认值上，非法值回落默认。 */
export function resolveCurveConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.intimacyCurve) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const D = CURVE_DEFAULTS;
  return {
    talkMax: num(raw.talkMax, D.talkMax, 1, 100),
    talkK: num(raw.talkK, D.talkK, 1, 100),
    affinityMax: num(raw.affinityMax, D.affinityMax, 1, 100),
    affinityMin: num(raw.affinityMin, D.affinityMin, -100, 0),
    affinityPositiveRate: num(raw.affinityPositiveRate, D.affinityPositiveRate, 0.1, 5),
    affinityNegativeRate: num(raw.affinityNegativeRate, D.affinityNegativeRate, 0.1, 5),
    gateMinScore: num(raw.gateMinScore, D.gateMinScore, 0, 100),
    gateFloor: num(raw.gateFloor, D.gateFloor, 0, 100)
  };
}

/**
 * 聊天量的饱和曲线：25×(1−e^(−n/k))。
 * 边际递减——第 1 条最值钱，越聊越薄；10 条约 17.8（旧线性是满 25）。
 * @param {number} n 近 7 天消息条数
 * @returns {number} 0~talkMax 的分数（整数，四舍五入）
 */
export function saturatingTalk(n, cfg = CURVE_DEFAULTS) {
  try {
    const c = cfg && typeof cfg === 'object' ? cfg : CURVE_DEFAULTS;
    const count = Number(n);
    if (!Number.isFinite(count) || count <= 0) return 0;
    const max = Number(c.talkMax) || CURVE_DEFAULTS.talkMax;
    const k = Number(c.talkK) || CURVE_DEFAULTS.talkK;
    const v = max * (1 - Math.exp(-count / k));
    return Math.round(Math.max(0, Math.min(max, v)) * 10) / 10;
  } catch {
    return 0;
  }
}

/**
 * 好感度 → 亲密度的那一份（正负双向）。
 *   s > base     → 正面饱和加分 (s−base)×rate，封顶 affinityMax
 *   wary ≤ s ≤ base → 中性带，给 0（不加不扣）
 *   s < wary     → 负面线性扣分 (s−wary)×rate，封底 affinityMin
 *   null/非法    → 0（没打过账的兼容）
 * @param {number|null} s 好感平滑当前值（可为负，见 affinity-lib 负值域）
 * @param {{base:number, wary:number}} th 好感阈值（来自 affinity config）
 * @param {object} cfg 曲线参数
 * @returns {number} affinityMin ~ affinityMax 的分数
 */
export function affinityToIntimacy(s, th = {}, cfg = CURVE_DEFAULTS) {
  try {
    if (s === null || s === undefined || s === '') return 0;
    const score = Number(s);
    if (!Number.isFinite(score)) return 0;
    const c = cfg && typeof cfg === 'object' ? cfg : CURVE_DEFAULTS;
    const base = Number.isFinite(Number(th.base)) ? Number(th.base) : 60;
    const wary = Number.isFinite(Number(th.wary)) ? Number(th.wary) : 40;
    const max = Number(c.affinityMax) || CURVE_DEFAULTS.affinityMax;
    const min = Number.isFinite(Number(c.affinityMin)) ? Number(c.affinityMin) : CURVE_DEFAULTS.affinityMin;
    const posRate = Number(c.affinityPositiveRate) || CURVE_DEFAULTS.affinityPositiveRate;
    const negRate = Number(c.affinityNegativeRate) || CURVE_DEFAULTS.affinityNegativeRate;
    let v;
    if (score > base) v = (score - base) * posRate;
    else if (score < wary) v = (score - wary) * negRate;
    else return 0;
    return Math.round(Math.max(min, Math.min(max, v)) * 10) / 10;
  } catch {
    return 0;
  }
}

/**
 * 高档解锁 gate：有账本且好感低于达标线 → 封顶到 gateFloor（进不了亲近/交心档）。
 * 没账本（null）或家人（owner）不受限——前者兼容、后者家人豁免。
 * @param {number} score 已算好并封顶的亲密度分数
 * @param {number|null} s 好感平滑当前值
 * @param {object} opts { owner:boolean }
 * @param {object} cfg 曲线参数
 * @returns {number} gate 之后的分数
 */
export function applyHighTierGate(score, s, opts = {}, cfg = CURVE_DEFAULTS) {
  try {
    const v = Number(score);
    if (!Number.isFinite(v)) return 0;
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.owner === true) return v;
    if (s === null || s === undefined || s === '') return v;
    const sv = Number(s);
    if (!Number.isFinite(sv)) return v;
    const c = cfg && typeof cfg === 'object' ? cfg : CURVE_DEFAULTS;
    const line = Number.isFinite(Number(c.gateMinScore)) ? Number(c.gateMinScore) : CURVE_DEFAULTS.gateMinScore;
    const floor = Number.isFinite(Number(c.gateFloor)) ? Number(c.gateFloor) : CURVE_DEFAULTS.gateFloor;
    if (sv < line) return Math.min(v, floor);
    return v;
  } catch {
    return Number.isFinite(Number(score)) ? Number(score) : 0;
  }
}

/** 供测试/排查用 */
export function curveCatalog() {
  return { defaults: { ...CURVE_DEFAULTS } };
}
