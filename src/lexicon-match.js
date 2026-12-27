// 词表命中层（2026-11-28）
//
// ── 为什么需要它 ───────────────────────────────────────────────────────────
// 事故（22:37:57）：老大说「要不要加你自己决定，就这一次机会」，
// `就这` 作为子串命中 → 好感判攻击 -14、情绪判 hurt_owner（生气+20.7 / 难过+18.6）。
// 这不是词不够，是**匹配方式错**：短口语词（就这/急了…）只有独立成句才是那个意思，
// 嵌在「就这一次 / 就这么定 / 就这吧」里是普通汉语。
//
// 社区规则式中文情感分析（cnsenti、HowNet、DUTIR 一脉）的做法是：
// 分句 → 词典命中 → 否定/程度窗口。本项目否定与程度已有（emotion-read-lib），
// 缺的是最外层这一刀：**分句边界**。所以这里只补这一层，不给每处再手写一条正则。
//
// ── 用法 ───────────────────────────────────────────────────────────────────
//   hitStandaloneClause(text, '就这')        // 短词：必须独立分句
//   firstStandaloneAwareMatch(text, re)      // 正则表：命中短词时自动校验分句
//   hasStandaloneWord(text)                  // 裸判断（如「她上一句是否挑衅」）
//
// 约束：宁可漏记，不可误记。「哈哈哈哈就这」算命中（前面是笑声填充），
// 「就这一次机会」「就这么定」不算。

const CLAUSE_SPLIT = /[，。！？；、,.!?;~～…\s]+/;
// 句首可带的语气/笑声填充：「哈哈哈哈就这」仍是独立成句
const LEADING_FILLER = /^[哈嘿嘻呵嚯哦嗯啊额呃唔啧呦哟~～…]+/;
// 词后可带的语气词：「就这吧」「就这点？」之外的尾巴
const TAIL_PARTICLES = /^[啊呀呢吧哈哦哟嘛么咯啦诶欸]+$/;

/** 按标点/空白分句，去掉空段。 */
export function splitClauses(text) {
  return String(text ?? '')
    .split(CLAUSE_SPLIT)
    .map((c) => c.trim())
    .filter(Boolean);
}

/**
 * 短口语词是否作为独立分句出现。
 * 「就这？」「哈哈哈哈就这」→ true；「就这一次机会」「就这么定」→ false。
 */
export function hitStandaloneClause(text, word) {
  const w = String(word ?? '');
  if (!w) return false;
  for (const raw of splitClauses(text)) {
    const c = raw.replace(LEADING_FILLER, '');
    if (c === w) return true;
    if (c.startsWith(w) && TAIL_PARTICLES.test(c.slice(w.length))) return true;
  }
  return false;
}

/** 需要「独立成句」才算数的短口语词（全库共用一份，别再各写各的正则）。 */
export const STANDALONE_WORDS = Object.freeze(['就这']);

/**
 * 在整句里找第一个「有效」命中：正则命中，且若命中的是短口语词，必须独立成句。
 * 不修改传入的 re（每次新建带 g 的副本），因此可安全复用模块级正则。
 * @returns {{index:number, matched:string}|null}
 */
export function firstStandaloneAwareMatch(text, re, standaloneWords = STANDALONE_WORDS) {
  const s = String(text ?? '');
  if (!s || !(re instanceof RegExp)) return null;
  const set = new Set(standaloneWords);
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const g = new RegExp(re.source, flags);
  let m;
  while ((m = g.exec(s))) {
    if (!m[0]) { g.lastIndex += 1; continue; }
    if (!set.has(m[0]) || hitStandaloneClause(s, m[0])) return { index: m.index, matched: m[0] };
  }
  return null;
}

/** 文本里是否出现某个（些）短口语坏词，且独立成句。 */
export function hasStandaloneWord(text, words = STANDALONE_WORDS) {
  return words.some((w) => hitStandaloneClause(text, w));
}
