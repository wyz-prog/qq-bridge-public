// 对话收尾识别（2026-10-27）—— 让她学会"话落了就不接"。
//
// ── 为什么需要它 ───────────────────────────────────────────────────────────
// 实测她最假的一点：**对方每发完一条她必回**。真人不是这样——收到"嗯嗯"
// "好的""哈哈哈"不会硬接，收到"晚安"只会还一句晚安，绝不会在"晚安"后面
// 再开新话题。收尾检测就是给这件事一个明确的临场判断：
//
//   · 明确收尾（晚安/拜拜/去忙了/不聊了）→ 还礼就收，甚至可以不回；
//     她判定不回时，可以直接 qq_mark_read + 设下一次唤醒（presleep-gate 里
//     "对方明确说结束语可跳过沉睡前观察"的口子本来就在，这里提醒她用）。
//   · 软应答（嗯嗯/好的/哈哈哈/6）→ 没新话题没提问，回不回都行，硬接最出戏。
//
// ── 设计约束（别改坏）────────────────────────────────────────────────────
// 1. **只给提示不定罪**。词表召回宽松，注入的是"你不用每条必回"的态度，
//    接不接仍由她定——这和 roast 的"角度不给原句"同一哲学。
// 2. **带问号的句子一律不算收尾**。"晚安？"是在问她事，"好吧？"是不服，
//    问号就是新话头。
// 3. **群聊不做（v1）**。群里"晚安"是跟全群说的，还一句是礼节不是硬聊，
//    误伤成本高；老大反馈的"人发完她必回"主要是私聊场景。
// 4. **与 roast 互斥**：窗口里有人正在骂她时，收尾检测闭嘴（骂战没有收尾）。
// 5. **成本为零**：纯本地字符串匹配，不命中不注入。

// 明确收尾：说了这些就是要把话放下。
export const CLOSERS_EXPLICIT = Object.freeze([
  '晚安', '古耐', '晚安啦', '晚安哦', '晚安安', '拜拜', '白白', 'bye', 'byebye',
  '下了', '先下了', '下线了', '挂了', '不聊了', '不说了', '去睡了', '去睡觉', '睡觉了',
  '我睡了', '先睡了', '困了睡了', '去忙了', '忙去了', '先忙', '我先忙', '干活去了',
  '回头聊', '改天聊', '下次聊', '明天聊', '明天见', '回见', '先走了', '我先走了',
  '走了', '撤了', '溜了', '上课去了', '去了'
]);

// 软应答：应了一声，话头落地。只收最典型的，宁漏勿滥——
// "好耶""来咯"这种带情绪的不算，那是话还没落。
export const CLOSERS_SOFT = Object.freeze([
  '嗯', '嗯嗯', '嗯呐', '嗯呢', '哦', '哦哦', '噢', '好', '好的', '好嘞', '好哒',
  '好吧', '行', '行吧', '中', '收到', '了解', '明白', '是的', '对', '对的',
  'ok', 'okay', '6', '666', '谢谢', '谢啦', '多谢', '麻烦你了', '辛苦了'
]);

// 弱应答（2026-11-04 拆出）：单字/叠字的「哦」「嗯嗯」「好」这类，只是随手一应，
// 连"话头落地"都算不上。旧版把它跟「好的/收到」同级注入"不用硬接"，实测后果是
// 私聊里对方回个「哦」，她就被口径带着草草收尾——老大原话「像赶着下班」。
// 弱应答走独立的轻口径：该接就接，别当收尾。
export const CLOSERS_WEAK = Object.freeze([
  '嗯', '嗯嗯', '嗯呐', '嗯呢', '哦', '哦哦', '噢', '好', '哦', '6', '666', '对'
]);

/** 归一化：去 CQ 码、去 @、去空白、小写。与 roast-lib 同一处理。 */
function normalize(text) {
  return String(text ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/@\S+/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 判断一条消息是不是收尾信号。
 * @returns {{ explicit: boolean, soft: boolean, weak: boolean, word: string }} word 为命中的词（日志用）
 *   weak = 单字级随手一应（哦/嗯嗯/6），soft 里再分出来的一层；weak 时 soft 仍为 true（向后兼容）。
 */
export function detectClosing(text) {
  const s = normalize(text);
  if (!s) {
    // 纯表情/纯图（剥掉 CQ 码后什么都不剩）：跟"嗯嗯"同一性质，话头落地。
    const raw = String(text ?? '');
    if (/\[CQ:[^\]]*\]/.test(raw)) return { explicit: false, soft: true, weak: true, word: '纯表情' };
    return { explicit: false, soft: false, weak: false, word: '' };
  }
  // 带问号 / 疑问语气词收尾 = 新话头，一律不算收尾。
  if (/[?？]/.test(s) || /(吗|呢|嘛|么)[啊吧呀哈]?$/.test(s)) {
    return { explicit: false, soft: false, weak: false, word: '' };
  }
  // 明确收尾优先：句尾命中才算——"去忙了"算，"忙着呢别打扰"不算。
  for (const w of CLOSERS_EXPLICIT) {
    if (s.endsWith(w) || s === w) return { explicit: true, soft: false, weak: false, word: w };
  }
  // 软应答：整条消息就是那个词（或词+语气尾巴），长了就不算——
  // "好的谢谢你我明天再去"里虽然有"好的"，但那是新话头的开头。
  // "好耶""好嘞"这种带情绪/自带动词的也不能靠前缀混进来：只认
  // ① 全等；② 词+限定语气尾巴（啦/呀/哦/嘞…最多两个字）；③ 词+最多 2 字的短尾巴。
  const cleaned = s.replace(/[！!~～。.，,、]+$/g, '');
  for (const w of CLOSERS_SOFT) {
    const wEsc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const withTail = new RegExp(`^${wEsc}[啦呀哦噢咧嘞哈呐哟哒]{0,2}$`);
    if (cleaned === w || withTail.test(cleaned) || (cleaned.endsWith(w) && cleaned.length <= w.length + 2)) {
      const weak = CLOSERS_WEAK.includes(w);
      return { explicit: false, soft: true, weak, word: w };
    }
  }
  // 哈哈刷屏（纯哈哈哈≥3个）= 笑而不语，话头落地。
  if (/^(哈哈+|嘿嘿+|嘻嘻+|呼呼+|233+|草(?!泥马))+$/.test(s)) {
    return { explicit: false, soft: true, weak: true, word: '哈哈哈' };
  }
  return { explicit: false, soft: false, weak: false, word: '' };
}

/**
 * 生成收尾提示。空串 = 不注入。
 * @param {object} opts
 * @param {boolean} opts.explicit 是否明确收尾（晚安/拜拜级）
 * @param {boolean} opts.soft 是否软应答（嗯嗯/好的级）
 * @param {boolean} opts.weak 是否弱应答（哦/嗯嗯单字级——不当收尾，正常轻接）
 * @param {number} [opts.preSleepMs] 沉睡前观察窗口（提示里引用，与 presleep-gate 口径一致）
 */
export function buildClosingNudge({ explicit = false, soft = false, weak = false, preSleepMs = 180000 } = {}) {
  if (explicit) {
    return [
      '【他在收尾】这句是明确收尾的话，不是新话题——**别在"晚安"后面再开话头**，那最像客服。',
      '两条路：① 还礼就收——一个表情或两个字，到此为止；② 这轮不回：直接结束这一轮就行，不用调已读/收尾工具（对方明确收尾，可以跳过沉睡前观察）。',
      ''
    ].join('\n') + '\n';
  }
  if (soft && weak) {
    return [
      '【随手一应，不是收尾】他这句只是单字应答（哦/嗯嗯这个级别），天还没聊死。',
      '想接就正常轻接一句（一两句以内），没接的兴致就只回个表情。**别把它当成收尾信号**——不是每条「哦」都是在说"不聊了"，直接退场反而像赶着下班。',
      ''
    ].join('\n') + '\n';
  }
  if (soft) {
    return [
      '【话头落了】他这句只是应了一声，没新话题也没问题给你。',
      '不用硬接：要么只回一个表情，要么直接结束这轮不说话（沉睡前观察照做，这是普通应答不算明确收尾）。没话找话比不回更出戏。',
      ''
    ].join('\n') + '\n';
  }
  return '';
}

// 供测试/排查用
export function closingCatalog() {
  return { explicit: CLOSERS_EXPLICIT.length, soft: CLOSERS_SOFT.length };
}
