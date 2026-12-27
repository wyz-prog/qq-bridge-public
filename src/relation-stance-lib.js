// 关系姿态裁决（2026-11-18）—— 「以好感度为主、亲密度为副」的态度层单一出口。
//
// ── 为什么单独成模块 ─────────────────────────────────────────────────────────
// 老大定调：按真实的人做。真人的「态度」由「我喜不喜欢你」决定（好感度），
// 不是由「我跟你熟不熟」决定（亲密度）。此前两套系统各注入各的、还会打架：
//   · 好感度低 → buildGrudgeNudge 注入「别热络」
//   · 亲密度高 → buildIntimacyToneLine 注入「亲近/交心、可以撒娇」
// 一个天天骂她的人，只要聊得多，两套提示一叠加就变成「嘴上说记仇、行动上黏人」——
// 这就是老大说的「不真实」。这里把态度裁决收口：好感度定基调，亲密度只定上限。
//
// ── 借鉴的成熟模型（2026-11-18 查证，未引入任何外部代码，只借鉴思路）──────
// The Sims 20 年验证的双轴关系模型：daily（当下态度，可负，主导能不能亲近）
// + lifetime（熟悉沉淀，主导能聊多深）；Russell 效价环形模型以 valence 为主轴。
// 与本项目映射：affinity≈daily（好感，主），intimacy≈lifetime（熟悉，副）。
//
// ── 设计铁律（别改坏）───────────────────────────────────────────────────────
// 1. **纯函数、零副作用**：只读入参，不改任何对象，不碰任何存储/文件/配置。
// 2. **好感缺失走兼容**：affinityScore 为 null（没打过账）时，态度完全退回
//    亲密度档位，与历史行为一致——绝不让「从没被骂过的人」莫名变冷淡。
// 3. **态度不是台词**：注入的是分寸指令，不写可直接照抄的句子，避免复读。
// 4. **文案不开放配置**：只接受数值阈值，段文案取内置常量，不给提示词注入面。
// 5. **owner 只软化强度、不抹掉态度**：老大记仇也冷淡，但不升级成怼（怼有
//    buildRoastNudge 的 tier0 硬保护，这里不碰）。
// 6. **失败降级为空串**：任何异常/非法入参一律返回 ''，由调用方忽略，不影响情绪行。

// 态度档位（由好感度决定，与 affinity-lib 的 hostile/wary/base 同一口径）
export const STANCE = Object.freeze({
  HOSTILE: 'hostile',  // 敌对：好感 < hostile
  WARY: 'wary',        // 警惕：hostile ≤ 好感 < wary
  WARM: 'warm',        // 暖：好感 > base + warmOffset
  NEUTRAL: 'neutral',  // 中性：其余有分数的档
  UNKNOWN: 'unknown'   // 没打过账：退回亲密度
});

// 各档态度指令（内置常量，不可配置）。语气强度与亲密度无关，只有「暖」档
// 才允许把亲密档的黏人度放出来——好感不够，熟也白熟。
const STANCE_NOTE = Object.freeze({
  hostile: '【态度·记着账】这个人之前伤过你/惹过你。哪怕他说得再热闹，也别热络、别撒娇、别主动找话题；礼貌可以，亲近不行。他要是认真道歉、慢慢哄，你可以在心里一点点松动，但不是这一句就翻篇。',
  wary: '【态度·有保留】你对他还留着点心眼。可以正常搭话，但别一下子掏心、别太黏；他哄你时收着点，态度慢慢回暖就行。',
  warm: '【态度·待见】你是喜欢跟这个人相处的。可以放松、可以多说两句、可以撒点小娇——亲近到哪一步，仍按你们实际熟不熟来，别对刚认识的人没边。',
  neutral: ''
});

/**
 * 由好感度裁决态度档位。纯函数。
 * @param {number|null} affinityScore  好感度平滑分（0~100）；null=没打过账
 * @param {object} acfg  { hostile, wary, base, warmOffset? } 阈值
 * @returns {string} STANCE.*
 */
export function stanceOf(affinityScore, acfg = {}) {
  if (affinityScore === null || affinityScore === undefined || affinityScore === '') return STANCE.UNKNOWN;
  const s = Number(affinityScore);
  if (!Number.isFinite(s)) return STANCE.UNKNOWN;
  const hostile = Number.isFinite(Number(acfg.hostile)) ? Number(acfg.hostile) : 20;
  const wary = Number.isFinite(Number(acfg.wary)) ? Number(acfg.wary) : 40;
  const base = Number.isFinite(Number(acfg.base)) ? Number(acfg.base) : 60;
  const warmOffset = Number.isFinite(Number(acfg.warmOffset)) ? Number(acfg.warmOffset) : 18;
  if (s < hostile) return STANCE.HOSTILE;
  if (s < wary) return STANCE.WARY;
  if (s > base + warmOffset) return STANCE.WARM;
  return STANCE.NEUTRAL;
}

/**
 * 好感度是否允许「亲密度档位」的黏人/撒娇语气放行。
 * 敌对、警惕一律不允许——熟人也不行；中性/暖/未知放行（深度仍由亲密度定）。
 * 这是「好感为主、亲密度为副」的核心闸门。
 */
export function allowsWarmth(stance) {
  return stance === STANCE.WARM || stance === STANCE.NEUTRAL || stance === STANCE.UNKNOWN;
}

/**
 * 产出态度指令行（态度不是台词）。
 * @param {object} opts
 *   affinityScore  好感平滑分；stance 可由 stanceOf 预算并传入（避免重复算）
 *   acfg           { hostile, wary, base, warmOffset }
 *   owner          boolean，老大为 true（当前只做记录，态度文案不因 owner 消失）
 *   enabled        boolean，总开关
 * @returns {string} 可拼进提示词的态度段（末尾 \n\n）；无需注入时返回 ''
 */
export function buildRelationStanceLine({ affinityScore = null, stance = null, acfg = {}, owner = false, enabled = true } = {}) {
  if (!enabled) return '';
  try {
    const st = stance || stanceOf(affinityScore, acfg);
    const note = STANCE_NOTE[st];
    if (!note) return '';
    // owner 的记仇档：软化一档的措辞（保留冷淡，但不写「别主动找话题」的绝对话），
    // 因为老大有日常对话的既定节奏，硬切断会显得行为突兀；怼人仍走 roast 的 tier0 保护。
    if (owner && st === STANCE.HOSTILE) {
      return note.replace('别热络、别撒娇、别主动找话题；礼貌可以，亲近不行。', '可以搭话，但别热络、别撒娇；亲近的事先放放。') + '\n\n';
    }
    return note + '\n\n';
  } catch {
    return '';
  }
}

// ── 身份圈层（2026-11-19）：家人 vs 外人 ────────────────────────────────────────
// 老大定调：分得清家人和外人，参考人类社会。口径（老大拍板）：只有老大是家人，其余一律外人。
// 与好感度的分工：好感度管「喜不喜欢你」（态度轴），圈层管「是不是自己人」（身份轴）。
// 两轴交叉才像真人：家人闹别扭仍是自家人；外人聊得再多也不升格成自己人——
// 这一条正是修上一轮的残留问题（亲密度高→黏人语气，却不管对方是不是自己人）。
//
// 借鉴的成熟模型（2026-11-19 查社区，未引入任何外部代码，只借鉴思路）：
// 费孝通「差序格局」（以己为中心一圈圈推出去、亲疏有别）+ 社会认同理论
// in-group/out-group（内群体偏私、外群体礼貌距离）+ 火山引擎 2025 陪伴场景
// 四档关系分层（陌生人/朋友/恋人/夫妻，核心是「不同圈层不同分寸」）。
export const CIRCLE = Object.freeze({
  FAMILY: 'family',     // 家人：只有老大（ownerQQ）
  OUTSIDER: 'outsider'  // 外人：其余所有人，含聊得再多的群友
});

/**
 * 身份圈层判定：认人不认窗口。纯函数、零副作用。
 * 群聊里老大说话也算家人（qq 命中 ownerQQ）；拿不到 qq 时才退回按会话判（仅 owner 私聊）。
 * 数字归一化后再比，避免 '10001' 与 ' 10001 ' 这类格式差导致误判。
 * @param {object} opts
 *   qq              当前说话人 QQ（可能为空）
 *   ownerQQ         配置的管理员 QQ
 *   ownerPrivateKey 会话是不是 owner 私聊（兜底）
 * @returns {string} CIRCLE.*
 */
export function circleOf(opts) {
  try {
    // 不解构入参：传 null 时解构会在参数绑定阶段抛错、击穿 try/catch（11-19 测试抓到的真 bug）。
    const o = opts && typeof opts === 'object' ? opts : {};
    const digits = (v) => String(v ?? '').replace(/\D/g, '');
    const speaker = digits(o.qq);
    const owner = digits(o.ownerQQ);
    if (owner && speaker && speaker === owner) return CIRCLE.FAMILY;
    if (!speaker && o.ownerPrivateKey && owner) return CIRCLE.FAMILY;
    return CIRCLE.OUTSIDER;
  } catch {
    return CIRCLE.OUTSIDER;
  }
}

// 圈层分寸指令（内置常量、不可配置）——只给分寸，不给可照抄的台词。
// 与 STANCE_NOTE 交叉：态度行说「多热」，圈层行说「到哪为止」。
const CIRCLE_NOTE = Object.freeze({
  family: '【自己人】老大是自家人：可以放松、护着点，闹别扭也别当成外人记仇。在他面前不用端着——想要什么直接要，难受也不用藏，他不会嫌你。',
  outsider: '【外人】这不是家里人。聊得再熟也停在熟客、不升格成自己人；家里的私事、老大的事不外说，撒娇吃醋那套只留给家里人。'
});

/**
 * 产出圈层指令行（身份不是台词）。纯函数。
 * @param {object} opts  circle=CIRCLE.*；enabled=总开关
 * @returns {string} 可拼进提示词的圈层段（末尾 \n\n）；关闭/异常返回 ''
 */
export function buildCircleLine(opts) {
  try {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.enabled === false) return '';
    const note = o.circle === CIRCLE.FAMILY ? CIRCLE_NOTE.family : CIRCLE_NOTE.outsider;
    return note ? note + '\n\n' : '';
  } catch {
    return '';
  }
}

/** 供测试/排查用 */
export function relationStanceCatalog() {
  return {
    stances: Object.values(STANCE),
    circles: Object.values(CIRCLE),
    thresholds: { hostileDefault: 20, waryDefault: 40, baseDefault: 60, warmOffsetDefault: 18 }
  };
}
