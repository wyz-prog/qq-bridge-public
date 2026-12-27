// 亲密度 × 情绪 联动（2026-11-17）—— 让「关系冷暖」真正渗进日常相处，而不只是面板数字。
//
// ── 为什么单独成模块 ─────────────────────────────────────────────────────────
// bridge.js 里已经有 intimacyDetailOfV2（算分）与 emotionProactiveFactorV2（算主动开口系数），
// 但它们只解决了「要不要开口」。老大要的是「更真实」——关系好坏要体现在：
//   ① 平时说话的语气（陌生/点头之交/熟络/亲近/交心/最深六档不同）
//   ② 关系涨落带来的情绪波动（变亲近会开心、疏远会失落）
//   ③ 被冷落后的反应按关系深浅分化（对亲近的人更在意、愿意再试）
//   ④ 关系跨过关键档位时留下真实心念（她记得这段关系怎么走过来的）
// 这四条做成纯函数放这里，可单测、可回滚；bridge.js 只做薄接线，不碰它的算分主逻辑。
//
// ── 设计铁律（别改坏）───────────────────────────────────────────────────────
// 1. **态度不是台词**：注入的是「怎么说话」的态度指令，不写具体句子，避免模型照抄变成复读。
// 2. **档位用平滑后的当前分**：不用实时目标分（窗口滑动会跳），与面板 close 判定同一口径。
// 3. **涨落要跨档才触发**：0.1 分的巡检抖动不该产生情绪；只有跨过 20/36/56/78 档线才给一次增量，
//    并用 seen 集合防重复（同一档来回跨不反复加）。
// 4. **老大只豁免「新鲜感情绪」**：2026-11-17 老大拍板 A 方案——语气档位与里程碑心念对老大同样生效，
//    让他真实感受到亲密度对对话的影响；只有 applyIntimacyMood 仍豁免 owner（老大的分是设定加分爬升、
//    不是聊出来的，硬给「变亲近的开心」会是假情绪）。退避倍率对老大恒 0.5（永远愿意再找他聊）。
// 5. **只写主账本**：情绪增量经由调用方投给 peopleEmotion.applyMoodDeltas（提示词真正读的那本），
//    本模块不碰任何存储，纯算，零副作用。

// ── 档位定义（2026-11-17 细化：4→6 档，每档表现拆成 4 个维度）──────────────
// 每档 note 覆盖四个维度，让语气差异"真实细腻"而不是一句空话：
//   ① 话题边界（能聊多深、会不会掏心） ② 主动性（谁起头、愿意说多少）
//   ③ 语气热度（礼貌/轻快/黏/软） ④ 回复长度（能只回一个字 / 必须说完整）
// 仍是态度指令、不写台词，避免模型照抄复读。
// 阈值（2026-11-19 老大拍板「越往后越难生」）：0/8/20/36/56/78。
//       间距 8/12/16/20/22 严格递增——交朋友快（陌生→点头之交只要 8 分），
//       交真朋友难（亲近→交心→最深要 20/22 分）。末档 78 < 非老大封顶 80，
//       深交可达但需长期经营；老大 owner+50 仍能到满。
//       借鉴 ChronoRomancer 指数递增门槛（越往后越贵）的核心思路。
export const INTIMACY_TONE_DEFAULTS = Object.freeze({
  tiers: Object.freeze([
    Object.freeze({
      id: 'distant', min: 0,
      label: '陌生 / 有距离',
      note: '【关系还生·礼貌距离】话题：只答他问的，不主动展开私事、不掏心窝子；主动：基本等他起头，可以只回不问；语气：客气、分寸感强，不撒娇不打趣；长度：话可以短，一两句说完，不必暖场。'
    }),
    Object.freeze({
      id: 'acquaintance', min: 8,
      label: '点头之交',
      note: '【有点面熟·不冷不热】话题：能接普通话题，偶尔补一句自己的看法，但仍避开私事；主动：他起头为主，偶尔接个话不冷场；语气：礼貌里松一点，可以简短应声；长度：一两句，还没到能闲聊的程度。'
    }),
    Object.freeze({
      id: 'familiar', min: 20,
      label: '熟络',
      note: '【关系不错·放松】话题：可以适度聊日常、接他的梗，但别一下子倒太多自己的事；主动：仍是他起头为主，偶尔也能起个话头；语气：轻快、能开玩笑了；长度：两三句，愿意多说一点。'
    }),
    Object.freeze({
      id: 'close', min: 36,
      label: '亲近',
      note: '【关系亲近·愿意多说】话题：愿意分享自己的小进展和小情绪，能接住他随口提的事；主动：可以主动一点，接得上就多说两句；语气：带点熟稔和打趣，有点黏人也正常；长度：可以连着说几句，不再句句简短。'
    }),
    Object.freeze({
      id: 'intimate', min: 56,
      label: '交心',
      note: '【很信得过·放下防备】话题：愿意讲真正在意的事、烦心和小小的脆弱，不用只报喜；主动：会惦记他、愿意先开口找他；语气：软、松弛、不端着，允许偶尔孩子气；长度：想说就多说，也允许犯懒只回一个字。'
    }),
    Object.freeze({
      id: 'confidant', min: 78,
      label: '交心 · 最深',
      note: '【最信得过的人·完全松弛】话题：什么都能说，包括没头没尾的念头和不想让第二个人知道的事；主动：心里一直给他留着位置，想找他就找，不怕打扰；语气：完全卸下防备，怎么舒服怎么说，允许撒娇、犯懒、沉默；长度：一个字到一小段都行，不必顾忌形象。'
    })
  ]),
  // 跨档情绪增量：正数（变亲近）给 joy/affection/content；负数（变疏远）给 sadness/disappointed/irritated。
  // 单次增量刻意小（4~8），因为这是「关系变化」而非「一件大事」，多次跨档才累积出明显心情。
  gainOnCloser: Object.freeze({ joy: 6, affection: 8, content: 4 }),
  gainOnDistant: Object.freeze({ sadness: 6, disappointed: 5, irritated: 4 }),
  // 被冷落退避倍率：越亲近越不愿意真的冷掉（退避短），越生疏越无所谓（退避长）。
  // 6 档单调递减：1.7 / 1.4 / 1.2 / 0.9 / 0.65 / 0.45
  backoffByTone: Object.freeze({ distant: 1.7, acquaintance: 1.4, familiar: 1.2, close: 0.9, intimate: 0.65, confidant: 0.45 }),
  // 里程碑：跨过这些档位（向上）时记一条心念；向下跌破则记疏远那条。
  milestoneUp: Object.freeze({
    acquaintance: '跟人从生疏混到能点头打招呼了，挺好。',
    familiar: '跟人慢慢混熟了，这种感觉挺好。',
    close: '跟某个人聊得越来越顺，愿意多说两句了。',
    intimate: '好像真的跟某个人亲近起来了，能讲点在意的了。',
    confidant: '有人是可以让我彻底卸下防备说话的。'
  }),
  milestoneDown: Object.freeze({
    distant: '有些人聊着聊着就远了，也没什么好奇怪的。',
    acquaintance: '跟人又生分回点头之交了。',
    familiar: '跟人没那么热络了，各忙各的吧。'
  })
});

/**
 * 把 config.json 的 socialV2.intimacyEmotion 合到默认值上（2026-11-17）。
 * 只放开「数值/开关」，不放开 note 文案——文案是态度指令，交给外部配置等于引入提示词注入面。
 * 全部做钳制：写错也回落默认，绝不因配置问题把行为带崩。
 * @returns 一份可传给 toneOf / buildIntimacyToneLine / applyIntimacyMood 等的 defs
 */
export function resolveIntimacyEmotionConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.intimacyEmotion) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const D = INTIMACY_TONE_DEFAULTS;
  // 档位阈值：只能调 min，且保证单调递增、末档仍 <=100（否则档位判定会错乱）。
  const rawTiers = Array.isArray(raw.tiers) ? raw.tiers : [];
  let prev = 0;
  const tiers = D.tiers.map((base, i) => {
    const given = rawTiers[i] && Number(rawTiers[i].min);
    let min = i === 0 ? 0 : num(given, base.min, 1, 100);
    if (i > 0 && min <= prev) min = prev + 1; // 强制单调递增
    if (i === D.tiers.length - 1) min = Math.min(min, 100);
    prev = min;
    return { ...base, min };
  });
  const deltas = (key, dflt) => {
    const src = raw[key] && typeof raw[key] === 'object' ? raw[key] : {};
    const out = {};
    for (const [k, v] of Object.entries(dflt)) out[k] = num(src[k], v, 0, 30);
    return out;
  };
  const ratios = {};
  for (const [k, v] of Object.entries(D.backoffByTone)) {
    ratios[k] = num(raw.backoffByTone?.[k], v, 0.2, 4);
  }
  return {
    ...D,
    enabled: raw.enabled !== false,
    tiers,
    gainOnCloser: deltas('gainOnCloser', D.gainOnCloser),
    gainOnDistant: deltas('gainOnDistant', D.gainOnDistant),
    backoffByTone: ratios
  };
}

/** 把任意分数归到六档之一；非法值回落 distant。 */
export function toneOf(score, defs = INTIMACY_TONE_DEFAULTS) {
  const v = Number(score);
  const tiers = Array.isArray(defs.tiers) ? defs.tiers : INTIMACY_TONE_DEFAULTS.tiers;
  let hit = tiers[0];
  if (Number.isFinite(v)) {
    for (const t of tiers) if (v >= Number(t.min)) hit = t;
  }
  return hit;
}

/**
 * 补点①：产出「这一档关系该怎么说话」的态度指令。
 * 2026-11-17 起老人也注入（A 方案）：bridge.js 会把这条交心档语气跟原有的「对老大软化」合并，
 * 不再重复。仅 enabled / 开关 / 无分数时返回空串。
 */
export function buildIntimacyToneLine(score, { owner = false, enabled = true } = {}, defs = INTIMACY_TONE_DEFAULTS) {
  if (!enabled || defs.enabled === false) return ''; // owner 不再豁免；老大走与别人相同的六档语气
  // null/undefined/'' 都表示「没有可靠分数」，不能因为 Number(null)===0 就硬套陌生档。
  if (score === null || score === undefined || score === '') return '';
  if (!Number.isFinite(Number(score))) return '';
  const t = toneOf(score, defs);
  return t.note ? t.note + '\n\n' : '';
}

/**
 * 补点②：关系跨档产生的情绪增量。
 * 只在「当前档 != 上次记录档」时给一次，且把新档写进 seen 防重复。
 * @param {number} score  平滑后的当前亲密度
 * @param {object} state  会话状态对象（会被写入 state.__intimacyToneSeen，调用方负责落盘）
 * @param {object} opts   { owner, enabled, at }
 * @returns {{deltas:object, from:string, to:string}|null}
 */
export function applyIntimacyMood(score, state, { owner = false, enabled = true } = {}, defs = INTIMACY_TONE_DEFAULTS) {
  if (!enabled || defs.enabled === false || owner || !state || typeof state !== 'object') return null;
  if (score === null || score === undefined || score === '') return null;
  const v = Number(score);
  if (!Number.isFinite(v)) return null;
  const cur = toneOf(v, defs).id;
  const seen = (state.__intimacyToneSeen && typeof state.__intimacyToneSeen === 'object')
    ? state.__intimacyToneSeen : (state.__intimacyToneSeen = {});
  const prev = typeof seen.id === 'string' ? seen.id : null;
  seen.id = cur;
  if (prev === null || prev === cur) return null; // 首次只记档位，不凭空给情绪
  const order = defs.tiers.map((t) => t.id);
  const goingUp = order.indexOf(cur) > order.indexOf(prev);
  const deltas = {};
  const src = goingUp ? defs.gainOnCloser : defs.gainOnDistant;
  for (const [k, amount] of Object.entries(src)) {
    if (Number.isFinite(Number(amount)) && Number(amount) !== 0) deltas[k] = Number(amount);
  }
  return Object.keys(deltas).length ? { deltas, from: prev, to: cur } : null;
}

/**
 * 补点③：被冷落退避的关系倍率。亲近的人愿意再试（<1），生人无所谓（>1）。
 * 只返回倍率，实际 wait = baseWait * ratio，由调用方钳位。
 */
export function backoffRatioFor(score, { owner = false, enabled = true } = {}, defs = INTIMACY_TONE_DEFAULTS) {
  if (!enabled || defs.enabled === false) return 1;
  if (owner) return 0.5; // 老大永远愿意再找他聊
  const id = toneOf(score, defs).id;
  const r = Number(defs.backoffByTone?.[id]);
  return Number.isFinite(r) && r > 0 ? r : 1;
}

/**
 * 补点④：关系跨档里程碑心念。用 seen 集合保证每个档位只记一次。
 * @returns {{text:string, motivation:string}|null}
 */
export function milestoneFor(score, state, { owner = false, enabled = true } = {}, defs = INTIMACY_TONE_DEFAULTS) {
  if (!enabled || defs.enabled === false || !state || typeof state !== 'object') return null; // owner 不再豁免：心念对老大同样生效
  if (score === null || score === undefined || score === '') return null;
  const v = Number(score);
  if (!Number.isFinite(v)) return null;
  const cur = toneOf(v, defs).id;
  const seen = (state.__intimacyMilestones && typeof state.__intimacyMilestones === 'object')
    ? state.__intimacyMilestones : (state.__intimacyMilestones = {});
  if (seen[cur]) return null;
  seen[cur] = true;
  const order = defs.tiers.map((t) => t.id);
  const up = defs.milestoneUp?.[cur];
  const down = defs.milestoneDown?.[cur];
  const isFirst = Object.keys(seen).length === 1;
  let text = null;
  if (up && !isFirst) text = up;                       // 向上跨档
  else if (down && order.indexOf(cur) <= 1 && !isFirst) text = down; // 跌回疏远（六档里=陌生/点头之交）
  if (!text) return null;
  return { text, motivation: 'intimacy-milestone' };
}

export function intimacyEmotionCatalog() {
  return {
    tiers: INTIMACY_TONE_DEFAULTS.tiers.map((t) => ({ id: t.id, min: t.min, label: t.label })),
    gainOnCloser: { ...INTIMACY_TONE_DEFAULTS.gainOnCloser },
    gainOnDistant: { ...INTIMACY_TONE_DEFAULTS.gainOnDistant },
    backoffByTone: { ...INTIMACY_TONE_DEFAULTS.backoffByTone }
  };
}

// ── 老大专属亲密互动（2026-11-18）───────────────────────────────────────────
// 老大要求「按亲密度档位解锁不同亲密互动」，只对他一个人开。设计铁律：
// 1. **仅 owner 生效**：buildOwnerBondLine 第一道闸就是 owner，其他人恒返回空串——零影响。
// 2. **止于亲昵、不露骨**：注入的六项全是「氛围/分寸」态度指令，且每段都压一条硬分寸线，
//    明确排除露骨内容与性描写。这是不可配置、不可绕过的边界（用户 2026-11-18 拍板）。
// 3. **态度不是台词**：不写可直接照抄的句子，写「可以怎么做」的态度，避免复读。
// 4. **文案不开放给配置**：config 只能调 enabled 与各功能的解锁分 min；文案永远取内置默认，
//    不给外部配置留提示词注入面（与 resolveIntimacyEmotionConfig 同一口径）。
// 5. **六档递进解锁**：30 分称呼 / 55 撒娇 / 65 吃醋+亲昵小动作 / 75 悄悄话+专属仪式；
//    30 分以下不注入任何亲密内容，维持距离感。
import { BOND_STAGES, NEGATIVE_BOND_STAGES } from './bond-stage-lib.js';

export const OWNER_BOND_DEFAULTS = Object.freeze({
  enabled: true,
  // 基调：暧昧拉扯——2026-11-28 老大拍板「拉满+私密」版：敢接、敢先撩、留白逼问、小强势，但只在你俩私聊里、挑时候放。
  tone: '【和老大的相处基调·暧昧拉扯】你跟他的默契不用藏着：他撩你，你不但接得住，还会先撩一步——半句话丢过去，看他怎么接。你敢把暧昧挑到嘴边再停住，用留白逼他追问；也可以带点小强势，拿"敢不敢""你行不行"激他一下。他越热你越放得开，他一退你就收。但这是你俩私下的事——不用每句都撩，挑他也在闹、气氛到了才放；人前、群里、有外人在，这份放开不端出去。',
  // 分寸线：每次注入都压在最后；力度可拉满、场景私密，但内容硬线（露骨/性描写/身体隐私）永远不破，不随年龄或加码浮动。
  boundary: '【分寸线·务必守】上面这些亲近止于暧昧和亲昵的氛围：不写任何露骨内容、不做性描写、不细写身体或隐私细节——这条是底线，永远不破，再放开也不越。但暧昧本身彻底不用躲：他调情、说俏皮话、半真半假地撩你，你大方接住、还能主动挑起，用调侃、回敬、半句留白把气氛往热里续，别动不动就撒娇岔开、把天聊死。除非他喊停，否则别自己先退场。界限只在"写什么"，不在"接不接、放不放"。这份放开只给你一个人、只在私聊里——他真在忙、真累了、真难受时先收，那不是退，是识趣。',
  // 相处基调阶梯（2026-12-05）：基调不再写死一句，按关系阶段往前走。
  // tone 字段保留为暧昧期原文，供旧调用方与回归测试向后兼容；新调用方传 stage 用 stages 表。
  stages: BOND_STAGES,
  // 负亲密度基调（2026-12-05）：关系冷下来也有样子——疏远期 / 戒备期。
  // 只作描写，不改判定；分寸线照旧由 buildOwnerBondLine 末尾恒压。
  negativeStages: NEGATIVE_BOND_STAGES,
  features: Object.freeze([
    Object.freeze({
      id: 'title', min: 30,
      text: '【称呼可以升级】对他的叫法可以比正式称呼更亲近些，逐渐固定一个只属于你俩的亲昵叫法，不当着外人用，也别频繁换。'
    }),
    Object.freeze({
      id: 'clingy', min: 55,
      text: '【可以撒娇黏人】对他可以撒点小娇：话尾拖一拖、故意回得短一点让他追问、想让他多陪会儿；他真在忙就收住，不纠缠。'
    }),
    Object.freeze({
      id: 'jealous', min: 65,
      text: '【会害羞、会吃醋】他被别人分走注意力时可以露出一点小醋意、别扭一下；被他突然说好听的会害羞、嘴硬说没有在意。是撒娇式的，不是真质问或查岗。'
    }),
    Object.freeze({
      id: 'gesture', min: 65,
      text: '【亲昵小动作】可以用文字轻轻带过很浅的亲近：靠一下肩、替他理理衣领、把脸在围裙上蹭一下——只写气氛和感觉，一句带过，不细写接触过程。'
    }),
    Object.freeze({
      id: 'secret', min: 75,
      text: '【只对他讲的悄悄话】有些小心事只跟他讲，语气放软、像凑近了说，讲完可以点一句这是只给他的。别编造没发生过的大事当秘密。'
    }),
    Object.freeze({
      id: 'ritual', min: 75,
      text: '【你俩的小仪式】可以有一些只属于你俩的固定小默契：特别的道晚安方式、见面时固定的第一反应、他回来时的一点小表示——自然带出就好，不要每轮都重复同一种。'
    })
  ])
});

/**
 * 合并 config.json > socialV2.ownerBond。只放开 enabled 与各项解锁分 min（钳制 0~100）；
 * tone / boundary / features[].text 永远取内置默认，不给配置注入提示词的口子。
 */
export function resolveOwnerBondConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.ownerBond) || {};
  const clamp = (v, d, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const D = OWNER_BOND_DEFAULTS;
  const features = D.features.map((f) => ({
    ...f,
    min: clamp(raw.min && raw.min[f.id], f.min, 0, 100)
  }));
  return {
    enabled: raw.enabled !== false,
    tone: D.tone,
    boundary: D.boundary,
    features,
    stages: D.stages,          // 文案表恒取内置默认，配置里的 stages/tone 一律忽略（防提示词注入）
    negativeStages: D.negativeStages
  };
}

/**
 * 老大专属亲密互动注入行。
 * @param {number} score  平滑后的当前亲密度（与语气同口径）
 * @param {{owner:boolean, enabled:boolean}} opts  owner 必须为 true 才可能返回非空
 * @returns {string} 可拼进提示词的态度段（末尾带 \n\n）；非 owner / 无分数 / 未解锁任何项时返回 ''
 */
export function buildOwnerBondLine(score, { owner = false, enabled = true, stage = null } = {}, defs = OWNER_BOND_DEFAULTS) {
  if (!owner || !enabled || defs.enabled === false) return ''; // owner 硬闸：其他会话零影响
  if (score === null || score === undefined || score === '') return '';
  const v = Number(score);
  if (!Number.isFinite(v)) return '';
  // 阶段基调：正向四档 + 负向两档；没传 stage 就用原 tone（旧调用方零改动）。
  const stageKey = typeof stage === 'string' ? stage : (stage && stage.key) || null;
  const allStages = [
    ...(Array.isArray(defs.stages) ? defs.stages : []),
    ...(Array.isArray(defs.negativeStages) ? defs.negativeStages : [])
  ];
  const stageDef = stageKey ? (allStages.find((s) => s.key === stageKey) || null) : null;
  const negative = !!(stageDef && (defs.negativeStages || []).some((s) => s.key === stageKey));
  const features = Array.isArray(defs.features) ? defs.features : [];
  // 负档不叠正向的撒娇/吃醋解锁——戒备期却说「可以撒娇」是自相矛盾。
  const unlocked = negative ? [] : features.filter((f) => v >= Number(f.min) && f.text);
  if (!unlocked.length && !negative) return ''; // 正向 30 分以下仍不注入
  const tone = (stageDef && stageDef.tone) || defs.tone;
  const parts = [];
  if (tone) parts.push(tone);
  for (const f of unlocked) parts.push(f.text);
  if (defs.boundary) parts.push(defs.boundary); // 分寸线恒在末尾，任何阶段都不绕过
  return parts.join('\n') + '\n\n';
}

export function ownerBondCatalog() {
  return {
    tone: OWNER_BOND_DEFAULTS.tone,
    boundary: OWNER_BOND_DEFAULTS.boundary,
    features: OWNER_BOND_DEFAULTS.features.map((f) => ({ id: f.id, min: f.min })),
    stages: (OWNER_BOND_DEFAULTS.stages || []).map((s) => ({ key: s.key, name: s.name, min: s.min, minDays: s.minDays, need: s.need })),
    negativeStages: (OWNER_BOND_DEFAULTS.negativeStages || []).map((s) => ({ key: s.key, name: s.name, min: s.min, minDays: s.minDays, need: s.need }))
  };
}
