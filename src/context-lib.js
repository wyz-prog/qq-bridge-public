// 语境 → 输出调节（2026-11-17）
//
// ── 为什么需要它 ───────────────────────────────────────────────────────────
// 情绪层解决的是「她此刻是什么底色」，这一层解决的是「这一轮该怎么回」。
// 同一句话在不同的局里，正确的回法完全不同：
//   · 他在打闹（"你个小笨蛋""哈哈哈你傻不傻"）→ 接梗、还一句嘴，认真就输了；
//   · 他在真骂（"你就是个废物"）→ 别卖萌别撒娇，稳住，一句顶回去或冷淡收住；
//   · 他在走心（"最近有点撑不住"）→ 别抖机灵别讲道理，先接住；
//   · 他在忙/不想聊（"在忙""嗯"）→ 别追问别连发，一句话收住。
// 没有这一层时，她只有一套默认语气，于是打闹时讲道理、走心时抛梗、被冷落时连追三句。
//
// ── 设计约束（别改坏）────────────────────────────────────────────────────
// 1. **只调输出，不记账**。这一层不碰情绪/好感/亲密度任何一个数值，纯提示词。
//    记账的语义判定在 roast-lib / emotion-lib，这里只读它们的结果，避免两处标准打架。
// 2. **一行、有上限**。每轮最多注入一行（约 60~90 字），不重复说情绪层已经说过的话。
// 3. **文案不接受外部配置**。config 只放开"开关/句数/要不要还嘴/要不要表情"这类
//    数值与布尔；hint/avoid 文案写死在代码里——让配置能改文案等于开一个提示词注入面，
//    与 intimacy-emotion-lib 的处理保持一致。
// 4. **判不出就退回日常**。信号不够强时宁可走 daily，也别硬编一个"冲突"让她紧张。
// 5. **剥引用块**（2026-11-18）：SERIOUS_LEAD 直接对文本跑正则，引用里若含"压力/委屈"
//    等词（引用的是旧话），会把打闹误判成走心 → 输出策略全错。单一真源在 roast-lib。

import { stripLeadingQuote } from './roast-lib.js';

export const CONTEXT_KINDS = Object.freeze(['spat', 'serious', 'playful', 'chilly', 'daily']);

export const CONTEXT_DEFAULTS = Object.freeze({
  enabled: true,
  // daily 是兜底语境，绝大多数轮次都是它。留着它注入是为了「别总结、别客套」这条
  // 长期存在的毛病；嫌吵可以在这里关掉，只保留有信号的那四种。
  injectDaily: true,
  contexts: Object.freeze({
    playful: Object.freeze({
      label: '打闹',
      hint: '他这句是闹着玩，不是真骂。接住梗顺着闹，别认真',
      maxSentences: 2,
      retort: true,
      askBack: false,
      sticker: true,
      avoid: Object.freeze(['讲道理', '安慰腔', '反教育'])
    }),
    spat: Object.freeze({
      label: '冲突',
      hint: '他这句是真冲你来的。稳住，别急着解释——一句顶回去，或者冷淡收住',
      maxSentences: 2,
      retort: true,
      askBack: false,
      sticker: false,
      avoid: Object.freeze(['撒娇', '先道歉', '长篇解释'])
    }),
    serious: Object.freeze({
      label: '走心',
      hint: '他这句是走心的，不是开玩笑。先接住他的情绪，再说话',
      maxSentences: 4,
      retort: false,
      askBack: true,
      sticker: false,
      avoid: Object.freeze(['玩梗', '抖机灵', '讲道理'])
    }),
    chilly: Object.freeze({
      label: '冷场',
      hint: '他在忙或不太想聊，别硬撑话题',
      maxSentences: 1,
      retort: false,
      askBack: false,
      sticker: false,
      avoid: Object.freeze(['追问', '连发', '硬找话题'])
    }),
    daily: Object.freeze({
      label: '日常',
      hint: '平常聊天，自然接话就行',
      maxSentences: 3,
      retort: false,
      askBack: true,
      sticker: true,
      avoid: Object.freeze(['总结', '客套', '长篇'])
    })
  })
});

const clampInt = (v, d, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
};

/**
 * 把 config.json 的 socialV2.contextOutput 合到默认值上。
 * 只放开：总开关、daily 是否注入、每种语境的 maxSentences/retort/askBack/sticker/enabled。
 * 文案（label/hint/avoid）不可配——见文件头第 3 条。
 */
export function resolveContextConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.contextOutput) || {};
  const D = CONTEXT_DEFAULTS;
  const contexts = {};
  for (const kind of CONTEXT_KINDS) {
    const base = D.contexts[kind];
    const src = (raw.contexts && raw.contexts[kind]) || {};
    contexts[kind] = {
      ...base,
      enabled: src.enabled !== false,
      maxSentences: clampInt(src.maxSentences, base.maxSentences, 1, 6),
      retort: src.retort === undefined ? base.retort : !!src.retort,
      askBack: src.askBack === undefined ? base.askBack : !!src.askBack,
      sticker: src.sticker === undefined ? base.sticker : !!src.sticker
    };
  }
  return {
    enabled: raw.enabled !== false,
    injectDaily: raw.injectDaily === undefined ? D.injectDaily : !!raw.injectDaily,
    contexts
  };
}

const has = (events, type) => {
  if (!Array.isArray(events)) return false;
  for (const e of events) {
    if (e && e.type === type) return true;
  }
  return false;
};

// 走心的显式信号：不一定有"难过"这类情绪词，但明显是在讲正经事/自己的状态。
// 只认第一人称开头的说法，避免"你说他最近怎么样"这种替别人询问被算成走心。
const SERIOUS_LEAD = /(说实话|说真的|其实我|最近我|我最近|我跟你说|我在想|我不太好|我有点撑|有点累|压力|难受|崩溃|烦死|不开心|委屈|想哭)/;

/**
 * 判这一轮的语境。输入全部来自已算好的本地信号，不额外读盘、不调模型。
 * @param {object} p
 * @param {string} p.text        最近一条入站消息原文
 * @param {Array}  p.events      detectEmotionEvents 的结果（可为空）
 * @param {boolean} p.attack     这条消息是否被判攻击（classifyMessage().attack）
 * @param {boolean} p.playful    是否被判为打闹（detectRoast().playful）
 * @param {number} p.attackCount 回看窗口里的攻击条数（连击）
 * @param {boolean} p.isGroup    是否群聊
 * @param {boolean} p.directedAtSelf 群聊里是否点名她（私聊恒为 true）
 * @returns {{kind:string,label:string,hint:string,directives:object,reason:string}}
 */
export function detectContext({ text = '', events = [], attack = false, playful = false, attackCount = 1, isGroup = false, directedAtSelf = false } = {}) {
  // 剥段首引用块：只用当前这句正文判走心。引用里若有旧的"压力/委屈"，
  // 不剥会把接梗打闹判成走心，回复策略整个反过来（少说话、不顶嘴、先接情绪）。
  const s = stripLeadingQuote(text);
  // 优先级：真冲突 > 走心 > 打闹 > 冷场 > 日常。
  // 为什么走心压在打闹上面：他边哭边开玩笑时，"先接住"比"接梗"重要；反过来会显得没心没肺。
  // 为什么冲突压在最上面：真骂到她头上时，任何"顺着闹"的解读都是误判，代价最大。
  if (attack && attackCount >= 2) {
    return pick('spat', '接连几条都在骂她');
  }
  if (attack && (!isGroup || directedAtSelf)) {
    return pick('spat', '这条被判成攻击她');
  }
  if (has(events, 'worry') || SERIOUS_LEAD.test(s)) {
    return pick('serious', '他在讲自己的状态/正经事');
  }
  if (playful) {
    return pick('playful', '打闹豁免命中（亲昵形态 + 软词）');
  }
  if (has(events, 'laughter')) {
    return pick('playful', '单纯在笑');
  }
  if (has(events, 'busy_dismiss') || has(events, 'dismissive')) {
    return pick('chilly', '他在忙 / 回得很短');
  }
  return pick('daily', '没有更强信号');

  function pick(kind, reason) {
    const c = CONTEXT_DEFAULTS.contexts[kind];
    return {
      kind,
      label: c.label,
      hint: c.hint,
      directives: {
        maxSentences: c.maxSentences,
        retort: c.retort,
        askBack: c.askBack,
        sticker: c.sticker,
        avoid: c.avoid
      },
      reason
    };
  }
}

/**
 * 把语境拼成一行提示词。判不出/关掉时返回空串（零 token）。
 * @param {string} kind
 * @param {object} defs resolveContextConfig() 的结果
 */
export function buildContextLine(kind, defs = CONTEXT_DEFAULTS) {
  const d = defs || CONTEXT_DEFAULTS;
  if (d.enabled === false) return '';
  const c = d.contexts && d.contexts[kind];
  if (!c || c.enabled === false) return '';
  if (kind === 'daily' && d.injectDaily === false) return '';
  const bits = [`不超过 ${c.maxSentences} 句`];
  if (c.retort) bits.push('可以还一句嘴');
  if (c.askBack) bits.push('想接就追一句');
  bits.push(c.sticker ? '最多配一张表情' : '这轮别发表情');
  const avoid = (c.avoid || []).map((x) => `别${x}`).join('、');
  return `【此刻语境】${c.label}｜${c.hint}${avoid ? `；${avoid}` : ''}；${bits.join('，')}。\n`;
}

/** 给控制台/测试看的目录。 */
export function contextCatalog() {
  return CONTEXT_KINDS.map((k) => {
    const c = CONTEXT_DEFAULTS.contexts[k];
    return { kind: k, label: c.label, hint: c.hint, maxSentences: c.maxSentences, retort: c.retort, askBack: c.askBack, sticker: c.sticker };
  });
}
