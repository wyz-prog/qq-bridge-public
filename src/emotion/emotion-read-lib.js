/**
 * emotion-read-lib.js —— 读懂「对方此刻的情绪」（2026-11-19 建，同日 02:30 升级维度）
 *
 * 与 emotion-lib / emotion-people 的区别：那两套写「她自己的情绪」，本模块只读「对方」。
 * 设计铁律（用户 11-19 原话「能本地化就本地化，加入会话太费 token」）：
 *   · 纯本地词表 + 正则，零 token、零网络、零依赖；
 *   · 只把算好的**结论**交给上层注入 prompt，不把原文/词表塞进会话；
 *   · 宁可漏标不要乱标：跟 detectTone 同一套约束——乱标比没有更糟。
 *
 * 维度升级（11-19 02:30，用户「情绪维度太粗糙」）：
 *   · 单标签 → **多标签**：一句话可同时命中多种情绪（借鉴 NRC 一词多情绪关联），
 *     主情绪取优先级最高的 emotions[0]，其余作次情绪，兼容旧 readEmotion().key；
 *   · 7 类 → **17 类细分**（借鉴 Plutchik 强度分级 + DLUT 大类细分）：
 *     喜悦/得意/满足/感激/期待/好奇/亲近/愤怒/烦躁/嫌恶/担忧/低落/失望/孤独/疲惫/害羞/惊讶；
 *   · 二维 → **PAD 三维**（Mehrabian）：效价 valence / 唤醒 arousal / 支配 dominance，
 *     每类有 PAD 原型值，否定翻转效价，程度副词调唤醒；
 *   · 每类带 halfLifeMs 提示（负面退得慢、正面退得快）——供余温状态账(peer-emotion-state-lib)读取，
 *     本模块自身无状态、不落盘。
 *
 * 向后兼容：readEmotion().key/label/polarity/valence/arousal/intensity/negated/
 *   uncertain/gloss/toneTag/summary 全部保留，bridge 与 recordPeerEmotion 无需改动。
 */

import { firstStandaloneAwareMatch } from '../lexicon-match.js';

// PAD 三维原型：[效价 V, 唤醒 A, 支配 D]，各 -1..1。
// 支配度 D：>0 主动强势（怒/得意/嫌恶），<0 被动柔软（怕/亲近/害羞/孤独）。
// 半衰期 halfLifeMs：这条情绪若不刷新，多久衰减一半（负面长=有余温，正面短=来得快去得快）。
// 顺序即优先级：具体 > 泛化；主情绪 = 第一个命中的。
const READ_LEXICON = [
  // ── 正面 ──────────────────────────────────────────────
  { key: 'joy', label: '开心', polarity: 'positive', pad: [0.7, 0.5, 0.3], halfLifeMs: 2 * 60 * 60 * 1000,
    gloss: '他心情不错，接得住就一起高兴，别泼冷水',
    re: /哈哈+|笑死|乐死|嘿嘿|太好了|太爽|爽到|开心|高兴|美滋滋|喜提|冲啊|稳了|绝了|nb|牛[比b]|666|燃起来了/ },
  { key: 'pride', label: '得意', polarity: 'positive', pad: [0.5, 0.5, 0.7], halfLifeMs: 3 * 60 * 60 * 1000,
    gloss: '在显摆/求夸，捧一句就行，别拆台',
    re: /我厉害吧|牛吧|厉害吧|佩服我|崇拜我|我说的吧|果然|我就说|秀一下|得意/ },
  { key: 'content', label: '满足', polarity: 'positive', pad: [0.5, 0.1, 0.1], halfLifeMs: 4 * 60 * 60 * 1000,
    gloss: '状态平稳舒服，顺着聊别硬挑事',
    re: /挺好的|还不错|挺舒服|踏实|安心了|这样就好|挺好|满足了/ },
  { key: 'gratitude', label: '感激', polarity: 'positive', pad: [0.6, 0.3, -0.2], halfLifeMs: 2 * 60 * 60 * 1000,
    gloss: '在道谢，大方接住，别客气半天',
    re: /谢谢|多谢|感谢|谢了|太感谢|麻烦你了/ },
  { key: 'anticipation', label: '期待', polarity: 'positive', pad: [0.4, 0.5, 0.0], halfLifeMs: 3 * 60 * 60 * 1000,
    gloss: '在盼着什么，接住这份期待或一起期待',
    re: /期待|等不及|快点吧|什么时候|想看|打算|准备|约好/ },
  { key: 'curiosity', label: '好奇', polarity: 'neutral', pad: [0.3, 0.5, 0.1], halfLifeMs: 45 * 60 * 1000,
    gloss: '他好奇，卖个关子或直接满足都行，别装没看见',
    re: /为什么|怎么回事|真的吗|好奇|什么意思|咋回事|求解释/ },
  { key: 'affection', label: '亲近', polarity: 'positive', pad: [0.6, 0.3, -0.3], halfLifeMs: 48 * 60 * 60 * 1000,
    gloss: '在表达亲近/撒娇，接住比讲道理有用',
    re: /呜呜|人家|抱抱|摸摸|么么|委屈巴巴|想你|爱你|贴贴|嘛嘛|不理你了|哼{2,}/ },

  // ── 负面 ──────────────────────────────────────────────
  // 注意：这是「对方情绪」的余温，不是她自己的。对方发过火，下一句语气平了也别当没事——
  // 负面惯性(negative inertia)比正面强、退得慢，所以负面半衰期普遍长于正面，符合真人的余波。
  { key: 'anger', label: '生气', polarity: 'negative', pad: [-0.7, 0.8, 0.6], halfLifeMs: 4 * 60 * 60 * 1000,
    gloss: '在发火，先接情绪别讲理，别硬开玩笑',
    re: /气死|气哞|生气|发火|可恶|离谱|火大|烦死|恶心|滚|闭嘴|废物|垃圾|傻[逼b]|哈批|草麻了|妈的|tm的|nm|fuck|特么|什么玩意/ },
  { key: 'irritated', label: '烦躁', polarity: 'negative', pad: [-0.4, 0.6, 0.2], halfLifeMs: 3 * 60 * 60 * 1000,
    gloss: '有点不耐烦，简短回、别啰嗦，别再添堵',
    re: /烦|烦人|好烦|真烦|烦得很|吵死了|受不了|无语/ },
  { key: 'disgust', label: '嫌恶', polarity: 'negative', pad: [-0.6, 0.4, 0.4], halfLifeMs: 3 * 60 * 60 * 1000,
    gloss: '在表达不满/嫌弃，别硬凑，先退一步',
    re: /恶心|看不顺眼|恶心得|讨厌|够恶心的/ },
  { key: 'fear', label: '担忧', polarity: 'negative', pad: [-0.6, 0.6, -0.7], halfLifeMs: 3 * 60 * 60 * 1000,
    gloss: '在担心/有压力，先稳住他，给确定性',
    re: /担心|害怕|慌|焦虑|压力(好)?大|紧张|怕(死|死了)|完了|怎么办|睡不着|提心吊胆/ },
  { key: 'sadness', label: '低落', polarity: 'negative', pad: [-0.7, -0.3, -0.5], halfLifeMs: 8 * 60 * 60 * 1000,
    gloss: '情绪不好，先关心再谈事，少讲道理',
    re: /难过|伤心|想哭|哭了|崩溃|emo|好累|心累|委屈|不开心|不想(说|动|干)|摆烂|算了吧|无所谓了|累了/ },
  { key: 'disappointment', label: '失望', polarity: 'negative', pad: [-0.5, -0.2, -0.3], halfLifeMs: 6 * 60 * 60 * 1000,
    gloss: '他失望了，别找借口，先认再补',
    re: /失望|白费|白忙|浪费时间|就这|太让人失望|辜负/ },
  { key: 'lonely', label: '孤独', polarity: 'negative', pad: [-0.5, -0.2, -0.6], halfLifeMs: 14 * 60 * 60 * 1000,
    gloss: '他觉得孤单，多陪两句、给点确定感，别敷衍',
    re: /没人理|没人和我|就我一个|好孤单|孤独|没人陪|一个人/ },
  { key: 'fatigue', label: '疲惫', polarity: 'negative', pad: [-0.3, -0.6, -0.4], halfLifeMs: 6 * 60 * 60 * 1000,
    gloss: '他累了，别再抛话题折磨，简短收尾或让他歇',
    re: /好累|累死了|困|撑不住|不想动|精疲力尽|熬不动/ },
  { key: 'shyness', label: '害羞', polarity: 'neutral', pad: [-0.1, 0.4, -0.7], halfLifeMs: 45 * 60 * 1000,
    gloss: '他在害羞，别戳穿，轻轻带过更舒服',
    re: /害羞|不好意思|害羞了|脸红|别说了啦|讨厌啦/ },

  // ── 惊讶（高唤醒、中性效价）────────────────────────────
  { key: 'surprise', label: '惊讶', polarity: 'neutral', pad: [0.0, 0.9, -0.1], halfLifeMs: 30 * 60 * 1000,
    gloss: '信息量砸脸了，顺着他的惊讶补充或吐槽',
    re: /卧槽|我靠|不会吧|不是吧|离大谱|真假的|没搞错吧|我勒个|啊？？|？!|!？|！！？/ },
];

// 程度副词：放大/缩小强度。放在情绪词前 0~3 字内才算（避免误伤）。
const INTENSIFIERS = [
  { re: /(特别|非常|超级|巨|太|好|真|贼|老|极度|万分)/, mul: 1.5 },
  // 「X 死了 / 要死 / 得要命」是强度标记，不只是字面（2026-11-27 补，SentiStrength 同思路）
  { re: /(死了|死|得要命|要死)/, mul: 1.5 },
  { re: /(有点|有些|稍微|略|一点点|不算太)/, mul: 0.6 },
];

// 词级强度（2026-11-27）：以前所有命中一律 intensity=6，面板上全是 6.0，像假数据。
// 借鉴 SentiStrength（词表自带 2~5 强度 + 标点加成）与 NRC Affect Intensity Lexicon（0~1），
// 给每类分「弱/中/强」三档：强=8、中=6、弱=4，再叠程度副词与感叹号。
// 只收敛在词表层，不改任何下半层接口（intensity 仍是 1~9）。
const INTENSITY_WORDS = {
  joy: { strong: ['笑死', '乐死', '太爽', '爽到', '燃起来了', '绝了', 'nb', '牛比', '牛b'], weak: ['哈哈', '嘿嘿', '还行'] },
  pride: { strong: ['我厉害吧', '牛吧', '厉害吧', '佩服我', '崇拜我'], weak: ['秀一下', '得意'] },
  content: { strong: ['踏实', '安心了', '挺舒服'], weak: ['还不错', '挺好的'] },
  gratitude: { strong: ['太感谢', '多谢', '感谢'], weak: ['谢了', '麻烦你了'] },
  anticipation: { strong: ['等不及', '期待', '约好'], weak: ['打算', '准备', '什么时候'] },
  curiosity: { strong: ['为什么', '怎么回事', '什么意思', '咋回事'], weak: ['真的吗', '好奇'] },
  affection: { strong: ['爱你', '想你', '抱抱', '贴贴', '么么', '不理你了'], weak: ['呜呜', '人家', '嘛嘛', '哼'] },
  anger: { strong: ['气死', '气炸', '滚', '闭嘴', '废物', '垃圾', '傻逼', '傻b', '妈的', 'tm的', 'nm', 'fuck', '特么', '火大'], weak: ['离谱', '可恶', '什么玩意', '气哞'] },
  irritated: { strong: ['烦死', '吵死了', '受不了'], weak: ['烦', '无语'] },
  disgust: { strong: ['恶心', '恶心得', '讨厌'], weak: ['看不顺眼'] },
  fear: { strong: ['害怕', '慌', '焦虑', '压力好大', '压力大', '完了', '提心吊胆'], weak: ['担心', '紧张', '怎么办', '睡不着'] },
  sadness: { strong: ['崩溃', '想哭', '哭了', '心累', '不开心', '摆烂'], weak: ['难过', '委屈', '算了吧', '无所谓了', '累了'] },
  disappointment: { strong: ['太让人失望', '辜负', '白费', '白忙'], weak: ['失望', '就这'] },
  lonely: { strong: ['没人理', '没人陪', '孤独', '好孤单'], weak: ['一个人', '就我一个'] },
  fatigue: { strong: ['累死了', '精疲力尽', '撑不住', '熬不动'], weak: ['好累', '困', '不想动', '累了'] },
  shyness: { strong: ['脸红', '别说了啦'], weak: ['害羞', '不好意思', '讨厌啦'] },
  surprise: { strong: ['卧槽', '我靠', '离大谱', '不会吧', '不是吧'], weak: ['真假的', '没搞错吧'] },
};

/** 本次命中属于弱/中/强哪一档：强词优先于弱词（「气死」压过「离谱」）。 */
function strengthBase(item, text) {
  const lv = INTENSITY_WORDS[item.key] || {};
  if ((lv.strong || []).some((w) => text.includes(w))) return 8;
  if ((lv.weak || []).some((w) => text.includes(w))) return 4;
  return 6;
}

// 否定词：出现在情绪词前 1~3 字内 → 极性翻转 + 降强度。
const NEGATORS = /(不|没|无|别|非|並不|并不)/g;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** 在文本里定位一个正则首次命中的位置，返回 {index, matched} 或 null */
function firstMatch(s, re) {
  // 分句判据（2026-11-28）：短口语词（就这…）必须独立成句。
  // 「就这一次机会」里的「就这」不算失望，交给看有没有更靠后的真命中。
  return firstStandaloneAwareMatch(s, re);
}

/**
 * 判定某个命中是否被否定，以及程度副词。
 * 只看情绪词**前面最多 3 个字**（聊天里否定/程度都贴着情绪词）。
 */
function contextOf(s, index) {
  const head = s.slice(Math.max(0, index - 3), index);
  let negated = false;
  for (const m of head.matchAll(NEGATORS)) {
    // 只在紧邻处算否定（"不" 后最多隔 1 个字）
    if (head.length - (m.index + m[0].length) <= 1) negated = true;
  }
  let mul = 1;
  for (const it of INTENSIFIERS) {
    if (it.re.test(head)) mul = it.mul;
  }
  return { negated, mul };
}

/**
 * 把单个词表条目 + 上下文 → 一份情绪读数（PAD 三维 + 强度 + 置信度）。
 */
function readingOf(item, s, hit) {
  const { negated, mul } = contextOf(s, hit.index);
  // 否定翻转极性：positive <-> negative，neutral 保持；强度打折。
  let polarity = item.polarity;
  if (negated && polarity !== 'neutral') {
    polarity = polarity === 'positive' ? 'negative' : 'positive';
  }
  // 强度：词级强弱（强 8 / 中 6 / 弱 4）→ 程度副词缩放 → 感叹号加档（SentiStrength 口径）。
  let intensity = Math.round((negated ? 4 : strengthBase(item, s)) * mul);
  if (!negated) {
    const bangs = (s.match(/[!！]/g) || []).length;
    if (bangs >= 1) intensity += 1;
    if (bangs >= 2) intensity += 1;
  }
  intensity = clamp(intensity, 1, 9);

  // PAD：效价随极性翻转；唤醒随强度微调；支配随否定略降。
  const [pv, pa, pd] = item.pad;
  const valence = clamp(polarity === 'positive' ? Math.abs(pv) : polarity === 'negative' ? -Math.abs(pv) : 0, -1, 1);
  const arousal = clamp(pa * (0.6 + intensity / 15), -1, 1);
  const dominance = clamp(negated ? pd * 0.6 : pd, -1, 1);

  const label = negated ? `不${item.label}` : item.label;
  const gloss = negated ? `他并不是${item.label}，别按${item.label}接，先确认他真实感受` : item.gloss;

  // 置信度分级（防误标误导模型）：强信号=带感叹/命中词在句首 → 断言；弱信号=疑问/句中夹杂/否定翻转 → 仅供参考。
  // 模型本轮本来就全文读了这句话、天然懂反话，本地只需「别乱标」——弱信号降级让模型兜底，零额外 token。
  const looksQuestion = /[?？]$/.test(s) || /^(是不是|难道|你.*吗)/.test(s);
  const strong = /[!！]/.test(s) || (hit.index <= 1 && !negated && !looksQuestion);

  return {
    key: item.key,
    label,
    polarity,
    valence,
    arousal,
    dominance,
    intensity,
    negated,
    uncertain: !strong,
    gloss,
    halfLifeMs: item.halfLifeMs,
    toneTag: label, // 兼容层：上层若只想要一个标签，直接用它
  };
}

/**
 * 读对方的**全部**情绪（多标签）。返回按优先级排序的读数数组；无命中返回 []。
 * 一句话可同时命中多类，例如「哈哈我好担心你」→ joy + fear。
 */
export function readEmotions(text) {
  const s = String(text ?? '');
  if (!s) return [];
  const out = [];
  for (const item of READ_LEXICON) {
    const hit = firstMatch(s, item.re);
    if (!hit) continue;
    out.push(readingOf(item, s, hit));
  }
  return out;
}

/**
 * 读对方的情绪状态（主情绪，向后兼容旧接口）。
 *
 * @param {string} text 对方这句话的原文
 * @returns {null|object} null=平静/看不出来（零成本、不注入）；否则主情绪读数 +
 *   emotions[]（全部命中）/ primary（=emotions[0]）/ pad{V,A,D} / secondaryLabels / summary
 */
export function readEmotion(text) {
  const list = readEmotions(text);
  if (!list.length) return null;
  const primary = list[0];
  const pad = {
    valence: primary.valence,
    arousal: primary.arousal,
    dominance: primary.dominance,
  };
  const secondaryLabels = list.slice(1).map((r) => r.label);
  const summary = buildSummary(primary, secondaryLabels);
  return { ...primary, primary, emotions: list, pad, secondaryLabels, summary };
}

/** 拼一行给 prompt 的结论文本（主情绪断言/线索 + 次情绪简述），不塞原文或词表。 */
function buildSummary(primary, secondaryLabels) {
  const core = primary.uncertain
    ? `对方情绪线索（较弱，仅供参考，以你自己判断为准，别硬套）：可能是${primary.label}。`
    : `对方此刻情绪：${primary.label}（强度 ${primary.intensity}/9，${primary.polarity === 'positive' ? '正' : primary.polarity === 'negative' ? '负' : '中'}面，支配度 ${primary.dominance > 0.2 ? '偏主动' : primary.dominance < -0.2 ? '偏柔软' : '中性'}）。`;
  const tail = secondaryLabels.length ? ` 同时还有：${secondaryLabels.slice(0, 2).join('、')}。` : '';
  return core + tail + primary.gloss;
}

/**
 * 给 prompt 的一行注入文本。无情绪 → 返回 ''（不占 token）。
 * 上层拿到的就是这一行结论，不需要原文或词表。
 */
export function buildEmotionReadLine(text) {
  const r = readEmotion(text);
  return r ? r.summary : '';
}
