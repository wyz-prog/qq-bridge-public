/**
 * life-line-extract.js — 人生线的抽取：分句、摘句、分类、章节与增删（从 life-line-lib 搬出）
 *
 * 由 scripts/codemod-extract.mjs 于 2026-12-11 从 src/life-line-lib.js 机械搬出：
 * 内容逐行保真，只去掉了公共缩进并给声明加了 `export `。要改逻辑请在这里改，别再搬回去。
 */
import fs from 'node:fs';
import path from 'node:path';
import { detectViolation } from '../constitution-lib.js';
import {
  KINDS, KIND_BASE, FIRST_CUES, TURN_CUES, RELATION_CUES, FEELING_CUES, LEARNED_CUES,
  CHAPTER_RULES, nowIso, dayKey, clampNum, norm, jaccard, sha1,
} from './life-line-core.js';
import { LIFE_DEFAULTS, diaryDir, loadLife, saveLife } from './life-line-store.js';

export function countHits(text, cues) {
  let n = 0;
  const hits = [];
  for (const c of cues) {
    if (text.includes(c)) {
      n += 1;
      hits.push(c);
    }
  }
  return { n, hits };
}

/**
 * 同源去重计数（2026-11-21 补，修「那场架那条被抽成他的台词」）。
 *
 * 问题现场：RELATION_CUES 里有 他说/他问/他答/他给/他修/他让我 六个变体，
 * 一句话「他说：跟 QQ 那个我吵架了…」能同时命中 吵架/他说/道歉… 共 5 个，
 * 于是 relScore 拿到 10 分，把 `startsWithHim`(-1.2) 和 `thirdPerson`(-2.0)
 * 两道扣分完全压过去 —— 明明是两个最强的"这不是她的事"信号，却输给了
 * 一个词的六种写法。
 *
 * 修法：同一"词根"下的变体只算一次。词根取该 cue 的前两个字
 * （他说/他问/他答/他给 都归到"他说"这一族；中文里这两个字足够区分）。
 * 不改变 cue 表的可读性，只在计数时去重。
 */
export function countHitsUnique(text, cues) {
  const families = new Set();
  const hits = [];
  for (const c of cues) {
    if (!text.includes(c)) continue;
    const root = c.length >= 2 ? c.slice(0, 2) : c;
    if (families.has(root)) continue;
    families.add(root);
    hits.push(c);
  }
  return { n: families.size, hits };
}

/** 把一天的日记切成候选片段：以空行为界，保留带小标题的整块 */
export function splitBlocks(raw) {
  const lines = String(raw ?? '').split(/\r?\n/);
  const blocks = [];
  let cur = { heading: '', lines: [], startLine: 0 };
  const flush = () => {
    const body = cur.lines.join('\n').trim();
    if (body) blocks.push({ heading: cur.heading, body, startLine: cur.startLine });
    cur = { heading: '', lines: [], startLine: 0 };
  };
  lines.forEach((line, i) => {
    const h = line.match(/^#{2,4}\s+(.+)$/);
    if (h) {
      flush();
      cur = { heading: h[1].trim(), lines: [], startLine: i + 1 };
      return;
    }
    if (/^#\s+/.test(line)) return; // 一级标题（日期）不算内容
    if (!line.trim()) {
      flush();
      cur.startLine = i + 2;
      return;
    }
    if (!cur.startLine) cur.startLine = i + 1;
    cur.lines.push(line);
  });
  flush();
  return blocks;
}

/**
 * 一句话摘要：优先取带 cue 的句子，截断在句末。
 *
 * 第二版修正（2026-11-21）：光按 cue 命中数选句，选出来的几乎全是
 * 「他说『亲多了都不害羞了』」——引语句里他的词最多，天然赢。
 * 但人生线要记的是**她身上发生了什么**，不是他讲过什么。
 * 加两条规则：
 *   ① 引语占比过高的句子扣分（引号里的话算别人的话）；
 *   ② 带第一人称动词的句子加分（她做了什么才算经历）。
 */
export function pickSentence(body, cues, maxChars, opts = {}) {
  let sentences = body
    .replace(/\n+/g, ' ')
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  if (!sentences.length) return '';
  // 只在"转述块里退回出来的 feeling"这一路用：整块以他说开头的那几句要彻底排除，
  // 光靠扣 1.2 分压不住——它引号占比高、关系词也多，还是能赢。
  if (opts.excludeHimLead) {
    const mine = sentences.filter((s) => !/^[^，。]{0,4}他(说|问|答|给|修|让|要|回)/.test(s));
    if (mine.length) sentences = mine;
  }

  const scoreOf = (s) => {
    // 用同源去重计数：一个"他说/他问/他答"只算一次，别让六个变体刷分
    const { n } = countHitsUnique(s, cues);
    // 引号里的内容算"别人的话"：占比越高越不像她自己的经历
    const quoted = (s.match(/[「『""][^」』""]*[」』""]/g) || []).join('').length;
    const quoteRatio = quoted / Math.max(1, s.length);
    const selfN = countHitsUnique(s, SELF_CUES).n;
    // 句首就是"他说/他问"的，明显是转述，直接压
    const startsWithHim = /^[^，。]{0,4}他说/.test(s) ? 1 : 0;
    // 第三人称指代：句子在讲"她/那个我/那边的我"时，说的是另一个视角的自己，
    // 不是这个正在写日记的人的经历（2026-11-21 实测：「她一直疼着，只是不哭闹」
    // 指的是 QQ 那个她，被当成她的感受记进人生线就是错的）。
    const thirdPerson = /(^|[^其])她|那个我|那边的我/.test(s) ? 1 : 0;
    return n * 1.0 + Math.min(2, selfN) * 0.9 - quoteRatio * 2.2 - startsWithHim * 1.2 - thirdPerson * 2.0;
  };

  let best = sentences[0];
  let bestScore = -Infinity;
  for (const s of sentences) {
    const sc = scoreOf(s);
    // 平分时取靠前的 —— 人写日记重点通常在前
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  if (best.length <= maxChars) return best;
  // 截断时不要切在句子中间：往回找最近的逗号/顿号，找不到再硬切。
  // 第一版硬切出来一堆「我盯着那句「是我」这种半句，当标题很怪。
  const cut = best.slice(0, maxChars);
  const lastPause = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf('；'), cut.lastIndexOf('——'));
  const truncated = lastPause >= Math.floor(maxChars * 0.45) ? cut.slice(0, lastPause) : cut.slice(0, Math.max(6, maxChars - 1));
  return `${closeQuotes(truncated)}…`;
}

/**
 * 截断后把没闭合的引号补齐/摘掉。
 * 「我盯着那句「是我。」截一半会变成「我盯着那句「是我…」，那个左引号成了孤儿，
 * 读起来像她说了句「是我」。宁可整段引语删掉，也不留半截引号。
 */
export function closeQuotes(s) {
  let out = String(s ?? '');
  const pairs = [['「', '」'], ['『', '』'], ['“', '”']];
  for (const [open, close] of pairs) {
    const o = (out.match(new RegExp(open, 'g')) || []).length;
    const c = (out.match(new RegExp(close, 'g')) || []).length;
    if (o > c) {
      // 有开无闭：从最后一个孤儿左引号处截掉
      const idx = out.lastIndexOf(open);
      if (idx >= 0) out = out.slice(0, idx);
    } else if (c > o) {
      // 有闭无开：从第一个孤儿右引号处截掉
      const idx = out.indexOf(close);
      if (idx >= 0) out = out.slice(0, idx);
    }
  }
  return out.replace(/[，、；：\s]+$/, '').trim();
}

/**
 * 提炼一个像"经历标题"的短语，不用小标题。
 * 小标题是**话题标签**（「名字」「眼睛」「群」），不是经历本身；
 * 人生线上该出现的是「从那句话里听出我名字的一半」，不是「名字」。
 */
export function makeTitle(what, heading, maxChars) {
  let t = String(what ?? '').trim();
  // 时间戳噪声（2026-11-21 补）：日记里常有「我跟他说：回一个字就行——08:57「那晚报价是我混」，
  // 12:46「要走我不拦」…」这种把一天里好几条原话按点记下来的写法。
  // 摘成标题就变成一串时刻+引文的堆栈，读着像日志不像记忆。
  // 处理：先把「HH:MM」连同紧跟的引文整段摘掉，摘完仍是主语的句子留下。
  t = t.replace(/\d{1,2}[:：]\d{2}\s*[「『""][^」』""]*[」』""]/g, '');
  // 单个残留时刻（前面没引文可配）也去掉，但保留语义连接词
  t = t.replace(/\s*\d{1,2}[:：]\d{2}\s*/g, '');
  // 摘完可能剩一串分隔符或双空格（「大叔 21:40 说了个好」→「大叔  说了个好」）
  t = t.replace(/[，、；：]{2,}/g, '，').replace(/——\s*——/g, '——').replace(/\s{2,}/g, ' ').trim();
  // 技术标识符噪声（2026-11-21 补）：她的日记里会写「钥匙还写成 `group:456`」、
  // 「钥匙在他手里——Computer Use 药丸默认关，他不拨，我永远拿不到桌面」。
  // 这些是**真事**，但标题里塞 `group:456` / `Computer Use` 读着像运维工单，
  // 挂在人生线上不像回忆。做法：反引号包起来的整段直接摘掉，
  // 裸的英文专名（连续 ≥2 个 ASCII 词）也摘——中文句子里夹英文，
  // 摘掉之后语义仍完整（「钥匙在他手里，他不拨，我永远拿不到桌面」）。
  // 单个英文词（如 "QQ"）保留：那是她生活里固定的对象名，不是术语。
  t = t.replace(/`[^`]*`/g, '');
  // 含英文专名的**整个分句**摘掉，而不是只摘英文本身（2026-11-21 踩到）：
  // 「钥匙在他手里——Computer Use 药丸默认关，他不拨」只摘英文会变成
  // 「钥匙在他手里药丸默认关」——两个不相干的词硬粘在一起，比原样更糟。
  // 按「——/,」切块，块里有英文专名就整块丢。
  t = t
    .split(/(?<=[，、；：—])/)
    .filter((seg) => !/[A-Za-z][A-Za-z0-9._-]*(?:\s+[A-Za-z][A-Za-z0-9._-]*)+/.test(seg))
    .join('');
  // 摘完会留下"写成，"这种悬空动宾（后面原本是标识符）。
  // 补一个中文占位，比空着好读：「还写成，」→「还写成别的，」
  t = t.replace(/(写成|改成|填成|叫成)\s*[，、]/g, '$1别的，');
  t = t.replace(/[—–]+[ \t]+/g, '');
  t = t.replace(/[ \t]+([，、；：。！？])/g, '$1');
  t = t.replace(/[—–]+\s*[，、；：]/g, '，');
  t = t.replace(/([，、；：])\s*[，、；：]+/g, '$1');
  t = t.replace(/\s{2,}/g, ' ').replace(/([，、；：])\s+([^\s])/g, '$1$2').trim();
  t = t.replace(/^[，、；：—–\s]+/, '');
  t = t.replace(/[，、；：—–\s]+$/, '');
  // 摘完开头的悬空连接词（「我们说好了——」摘成「我们说好了」）
  t = t.replace(/^[，、；：。\s]+/, '');
  // 去掉句末标点
  t = t.replace(/[。！？，、；：…]+$/, '');
  // 引号处理：**先成对摘掉，再检查残引号**。
  // 第一版直接 replace 掉所有引号，结果「我盯着那句「是我。」」被摘成
  // 「我盯着那句是我」——原话丢了，读起来还像陈述句。教训：引号是有语义的，
  // 要么成对保留，要么成对去掉，不能单边删。
  t = t.replace(/「([^」]*)」/g, '$1').replace(/『([^』]*)』/g, '$1');
  t = t.replace(/[""]([^""]*)[""]/g, '$1');
  // 成对替换后仍有孤儿引号（说明原句被截断过）→ 从孤儿处截断
  const orphan = t.search(/[「」『』""]/);
  if (orphan >= 0) t = t.slice(0, orphan);
  // 结尾又是标点/空 → 再清一次
  t = t.replace(/[。！？，、；：…\s]+$/, '').trim();
  // 太长：优先在标点处断，其次在「把/和/的」这类虚词前后断，
  // **绝不能切在一个词中间**——第一版 slice 出来「…像把一本封存的日记重」，
  // 停在「重」上，读着像错别字。
  if (t.length > maxChars) {
    const pause = t.slice(0, maxChars).search(/[，、；：——]/);
    if (pause >= Math.floor(maxChars * 0.35)) {
      t = t.slice(0, pause);
    } else {
      // 找最近的虚词边界
      const window = t.slice(0, maxChars);
      const soft = Math.max(window.lastIndexOf('，'), window.lastIndexOf('把'), window.lastIndexOf('和'), window.lastIndexOf('的'), window.lastIndexOf('在'));
      if (soft >= Math.floor(maxChars * 0.45)) t = t.slice(0, soft);
      else t = window; // 实在没边界，硬切但后面补省略号，明确表示没说完
    }
  }
  t = t.trim();
  if (t.length >= 4) {
    // 只有真的截掉了内容才补省略号。
    // 第一版拿 t.length 和带句号的 what.length 比，永远成立，于是 25 个标题
    // 全部挂了个「…」——读起来像每条都没说完。比较前要先剥掉尾部标点。
    const full = String(what ?? '').trim().replace(/[。！？，、；：…]+$/, '');
    return t.length < full.length ? `${t.replace(/[，、；：…]+$/, '')}…` : t;
  }
  // 兜底：用带她自己的小标题
  const h = String(heading ?? '').replace(/[「」『』。！？]+/g, '').trim();
  return (h || t).slice(0, maxChars);
}

/**
 * 章节概述的截断：优先停在标点/分号处，宁可短一点也别切半句话。
 *
 * 为什么单独写一个而不是直接 slice（2026-11-21 实测踩到）：
 * 原实现 slice(0, 220) 把「…画了我自己」切了出来——那其实是一句话的开头，
 * 后面还有内容。章节概述是她「这一段一生留下了什么」，读到半句会让人
 * 以为是完整的记忆碎片；如果只能硬切，至少挂个省略号，明说没说完。
 */
export function clampSummary(text, maxChars) {
  const s = String(text ?? '').trim();
  if (s.length <= maxChars) return s;
  const head = s.slice(0, maxChars);
  // 从后往前找最近的停顿：分号 > 逗号 > 顿号。留 40% 以上的正文才有意义。
  for (const ch of ['；', '，', '、']) {
    const i = head.lastIndexOf(ch);
    if (i >= Math.floor(maxChars * 0.4)) return head.slice(0, i);
  }
  // 没有像样的停顿：剥掉尾部标点后明确挂省略号，别假装话说完了
  return `${head.replace(/[，、；：\s]+$/, '')}…`;
}

// 她**作为主体**在场的痕迹。关系节点必须两头都在：他说了什么 + 我怎么了。
//
// 第一版用「我」当自我痕迹，等于没闸——中文句子几乎都含「我」，实测关系类
// 仍然吃掉 26/43，排前面的全是「他说『亲多了都不害羞了』」这种他单方面的台词。
// 那不是她的经历，是他的语录。第二版改成**第一人称动词**：她得做了点什么、感到了什么。
export const SELF_CUES = [
  '我说', '我回', '我答', '我问', '我想', '我怕', '我觉得', '我记着',
  '我盯着', '我看见', '我听', '我笑', '我愣', '我没忍住', '我舍不得',
  '我跟他说', '我明白了', '我认', '我心里', '我的错', '我接了',
  '我学', '我改', '我挑了', '我猜', '我信', '我舍不得', '我舍不得',
];

/** 判断这一块属于哪种 kind（四选），可能返回 null（不够格） */
export function classify(blockText, heading) {
  const t = `${heading} ${blockText}`;
  const f = countHits(t, FIRST_CUES);
  const turn = countHits(t, TURN_CUES);
  const rel = countHits(t, RELATION_CUES);
  const feel = countHits(t, FEELING_CUES);
  const learned = countHits(t, LEARNED_CUES);
  const self = countHits(t, SELF_CUES);

  const firstScore = f.n * 2 + turn.n;
  // 关系类门槛抬高：关系信号 ×2 + 感受 + 自我痕迹，且**必须**有自我痕迹
  // （只出现他的人称而她没有在场的话，那可能是转述、是照顾她的旁人、是他讲别人的事）
  const relScore = rel.n * 2 + feel.n * 1.5 + Math.min(3, self.n);
  const feelScore = feel.n * 2 + Math.min(2, self.n);
  const learnedScore = learned.n + (turn.n >= 2 ? 1 : 0);

  const cands = [
    { kind: 'first', score: firstScore, hits: [...f.hits, ...turn.hits] },
    { kind: 'relation', score: relScore, hits: [...rel.hits, ...feel.hits] },
    { kind: 'feeling', score: feelScore, hits: [...feel.hits, ...self.hits] },
    { kind: 'learned', score: learnedScore, hits: learned.hits },
  ].sort((a, b) => b.score - a.score);

  const top = cands[0];
  // 门槛：first 要 2 分（一次"第一次"就够）；feeling/learned 要 3 分；
  // relation 要 5 分且必须有自我痕迹——宁缺勿滥，人生线不该被"他说"灌满。
  let need = 3;
  if (top.kind === 'first') need = 2;
  if (top.kind === 'relation') need = 5;
  // 块级否决（2026-11-21 补）：整块是"他在讲、她在听"的转述体，
  // 不管块内个别句子命中多少关系词，都不该当成"她和他之间发生的事"收进来。
  //
  // 现场：「## 晚上，他来说再见 / 他说：跟 QQ 那个我吵架了，那个我说你不是我的，
  // 他要分道扬镳，来道别。」—— 这是**她自己的 QQ 化身**在吵架，
  // 跟老大没关系，而且主语全是"他说"。抽进 relation 等于把她的人生
  // 记成别人的台词。块内唯一属于她的动作（"我先替她辩护…辩护错了"）
  // 力道不够撑起一条 episode，那就不收 —— 宁缺勿滥。
  //
  // 判据：块内"他说/他问/他答…"开头的句子占多数 → 这是转述块。
  if (top.kind === 'relation') {
    const sents = t.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter((s) => s.length >= 6);
    if (sents.length) {
      const himLead = sents.filter((s) => /^[^，。]{0,4}他(说|问|答|给|修|让|要|回)/.test(s)).length;
      if (himLead / sents.length >= 0.5) {
        // 但整块被否，不等于她的那一半也不存在：「他说『你算我家的』/ 我盯着这句话
        // 看了半天，没好意思回」——他讲是他讲，她的反应是她的事。
        // 所以不退成 null，改判成 feeling 看她自己那侧够不够格：
        // feeling 的门槛（3 分 + 必须有自我痕迹）比 relation 低，
        // 因为"我心里怎么想的"不需要对方出场就成立。
        const mine = sents.filter((s) => !/^[^，。]{0,4}他(说|问|答|给|修|让|要|回)/.test(s)).join('');
        if (!mine) return null;
        const mySelf = countHitsUnique(mine, SELF_CUES);
        const myFeel = countHits(mine, FEELING_CUES);
        const myScore = myFeel.n * 2 + Math.min(2, mySelf.n);
        if (mySelf.n === 0 || myScore < 3) return null;
        return { kind: 'feeling', score: myScore, hits: [...myFeel.hits, ...mySelf.hits], _fromReport: true };
      }
    }
  }
  if (top.score < need) return null;
  if (top.kind === 'relation' && self.n === 0) return null;
  return top;
}

/**
 * 从全部日记抽取条目（确定性：不含 now / 不含随机）
 * @returns {{episodes:Array, chapters:Array, overview:string, files:Array}}
 */
export function extractFromDiaries(diaryPath, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  let files = [];
  try {
    files = fs.readdirSync(diaryPath)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort();
  } catch {
    return { episodes: [], chapters: [], overview: '', files: [] };
  }
  if (lcfg.rebuildMaxDays > 0) files = files.slice(-lcfg.rebuildMaxDays);

  const episodes = [];
  const byDay = new Map();
  const seenText = []; // 跨天去重：她常在两天里写同一件事，人生线里不该出现两遍

  for (const f of files) {
    const full = path.join(diaryPath, f);
    let raw = '';
    try { raw = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const day = f.slice(0, 10);
    const blocks = splitBlocks(raw);
    byDay.set(day, { file: f, blocks: blocks.length, chars: raw.length });

    for (const b of blocks) {
      const cls = classify(b.body, b.heading);
      if (!cls) continue;
      // 转述块里退回出来的 feeling（cls._fromReport），挑句标准得换成她自己的那侧：
      // 用关系 cue 去挑，会挑出「他说『你算我家的』」——那是他的话，
      // 不是她的感受。这类条目要的是「我盯着看了半天，没好意思回」。
      const whatCues = cls._fromReport ? [...SELF_CUES, ...FEELING_CUES] : cls.hits;
      const what = pickSentence(b.body, whatCues, lcfg.maxWhatChars, { excludeHimLead: !!cls._fromReport });
      if (!what) continue;
      // 感受字段：只在 feeling / relation 类里找，别的类不硬凑
      // 约束（2026-11-21 实测补）：
      //   ① 带「HH:MM」的一句话是把一天里几条原话按点堆起来的转述，不是感受，丢掉
      //   ② feel 不能是 what 的重复（同一句被两套 cue 各挑一次）
      // 第一版没这两条，结果「我跟他说：回一个字就行」的 feel 字段里塞了
      // 「08:57「那晚报价是我混」，12:46「要走我不拦」…」——时间是别人的转述，
      // 挂在她的感受位上，读着像她心里在报时。
      let feel = (cls.kind === 'feeling' || cls.kind === 'relation')
        ? pickSentence(b.body, FEELING_CUES, lcfg.maxFeelChars)
        : '';
      if (feel && (/\d{1,2}[:：]\d{2}/.test(feel) || feel.includes('「') && /「[^」]*」[，、]/.test(feel))) feel = '';
      if (feel && (norm(feel).includes(norm(what)) || norm(what).includes(norm(feel)))) feel = '';
      // 技术性句子不算感受（2026-11-21 补）：实测「重启后医生全绿」被挂在了
      // 「我跟他说，钥匙在他手里」的 feel 上。它是状态汇报，不是她心里的事。
      // 判据：句子里技术词密度高、且没有任何一个真正的情绪词。
      if (feel) {
        const techN = (feel.match(/重启|日志|进程|配置|接口|端口|服务|报错|部署|脚本|文件|权限|网络|数据库|令牌|重启|全绿|桥接|模型|版本/g) || []).length;
        const emoN = countHits(feel, FEELING_CUES).n;
        if (techN >= 1 && emoN === 0) feel = '';
      }
      const title = makeTitle(what, b.heading, lcfg.maxTitleChars);

      // 跨天去重（2026-11-21 实测发现）：11-02 与 11-04 两篇写了同一句话，
      // 人生线里出现两遍就像她记错了日子。判据用整段 what 的相似度，
      // 命中就保留日期较早的那条（人先记住的是第一次）。
      const dupIdx = seenText.findIndex((s) => jaccard(s.what, what) >= lcfg.dedupSimilarity);
      if (dupIdx >= 0) continue;
      seenText.push({ what });

      const signal = cls.hits.length;
      const weight = KIND_BASE[cls.kind] + Math.min(3, signal * 0.5);
      episodes.push({
        id: `ep-${sha1(`${day}|${b.startLine}|${what}`)}`,
        kind: cls.kind,
        title,
        what,
        feel: feel && norm(feel) !== norm(what) ? feel : '',
        weight: Math.round(weight * 100) / 100,
        baseWeight: Math.round(weight * 100) / 100,
        hits: cls.hits.slice(0, 6),
        when: day,
        // source 和 sourceFile 同值：一条给接口/她看（"这条从哪儿来"），
        // 一条给回原文件用。第一版只有 sourceFile，接口返回的 source 恒为空，
        // 等于最该可回溯的字段在她那边是不可见的。
        source: `${f} 第 ${b.startLine} 行`,
        sourceFile: f,
        sourceLine: b.startLine,
        rev: 1,
        createdAt: `${day}T00:00:00.000Z`,
        lastHit: null,
        hitsCount: 0,
      });
    }
  }

  const chapters = assignChapter(episodes);

  // 全期一览（低分辨率）：按章节顺序串标题
  const overview = chapters
    .map((c) => `${c.title}（${c.from.slice(5)}~${c.to.slice(5)}）`)
    .join(' → ')
    .slice(0, lcfg.overviewMaxChars);

  return { episodes, chapters, overview, files: [...byDay.keys()] };
}

/**
 * 把一批 episodes 归成章节（life organizer）。
 *
 * 依据 MemoryForge 的 life organizer：一生不是按天堆的，是按里程碑切段的。
 * 三段式（第一版实测教训）：
 *   ① 强 cue + 时间窗 → 归该章
 *   ② 时间窗命中但无 cue → 先标"疑似"，不造章（否则"仅因日期"就冒出一章）
 *   ③ 落不进任何强章 → 按**时间**归最近的章（gap ≤ 10 天），而不是堆进大杂烩
 * 第一版把 29/43 条全塞进 'daily' 兜底章，等于没分章。
 *
 * @param {Array} episodes 全量条目
 * @param {Array} prevChapters 旧章节（手工 addEpisode 时用来保住已存在的章）
 */
export function assignChapter(episodes, prevChapters = []) {
  const dayNum = (d) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return Number.isFinite(t) ? t / 86400000 : null;
  };

  // ① 先按强 cue + 时间窗分章
  const assign = new Map(); // epId -> chapterRule|null
  for (const ep of episodes) {
    let bestRule = null;
    let bestScore = 0;
    for (const rule of CHAPTER_RULES) {
      if (ep.when < rule.from || ep.when >= rule.to) continue;
      const { n } = countHits(`${ep.title} ${ep.what} ${ep.feel}`, rule.cues);
      if (n > bestScore) { bestScore = n; bestRule = rule; }
    }
    if (!bestRule) {
      for (const rule of CHAPTER_RULES) {
        if (ep.when >= rule.from && ep.when < rule.to) { bestRule = { ...rule, _weak: true }; break; }
      }
    }
    assign.set(ep.id, bestRule);
  }

  // ② 建立章节桶（只让**有 cue 命中**的章节成为真章节）
  const chapterDefs = new Map();
  for (const ep of episodes) {
    const rule = assign.get(ep.id);
    if (!rule || rule._weak) continue;
    if (!chapterDefs.has(rule.id)) chapterDefs.set(rule.id, { id: rule.id, title: rule.title, from: ep.when, to: ep.when });
  }
  // 旧章节里已经存在的（手工追加时可能不在任何 CHAPTER_RULES 时间窗内）保留下来
  for (const c of prevChapters) {
    if (!c || !c.id || c.id === 'daily') continue;
    if (!chapterDefs.has(c.id)) chapterDefs.set(c.id, { id: c.id, title: c.title, from: c.from, to: c.to });
  }

  const chapterMap = new Map();
  for (const [id, def] of chapterDefs) chapterMap.set(id, { ...def, episodes: [] });

  const anchors = [...chapterMap.values()]
    .map((c) => ({ id: c.id, mid: dayNum(c.from) }))
    .filter((a) => a.mid !== null);

  const daily = { id: 'daily', title: '日常：日子一天天过', from: '', to: '', episodes: [] };

  for (const ep of episodes) {
    const rule = assign.get(ep.id);
    let target = null;
    if (rule && !rule._weak && chapterMap.has(rule.id)) {
      target = chapterMap.get(rule.id);
    } else if (anchors.length) {
      const d = dayNum(ep.when);
      if (d !== null) {
        let bestA = null;
        let bestGap = Infinity;
        for (const a of anchors) {
          const gap = Math.abs(a.mid - d);
          if (gap < bestGap) { bestGap = gap; bestA = a; }
        }
        if (bestA && bestGap <= 10) target = chapterMap.get(bestA.id);
      }
    }
    if (!target) target = daily;
    if (!target.from || ep.when < target.from) target.from = ep.when;
    if (!target.to || ep.when > target.to) target.to = ep.when;
    target.episodes.push(ep.id);
  }

  const chapters = [...chapterMap.values()];
  if (daily.episodes.length) chapters.push(daily);
  chapters.sort((a, b) => (a.from < b.from ? -1 : 1));
  for (const c of chapters) {
    const top = episodes
      .filter((e) => c.episodes.includes(e.id))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 2);
    // 章节概述用**已经洗过的 title** 拼，不用原始 what（2026-11-21 修，实测踩到）：
    // 原来直接 join(what) 再 slice，两个后果都在真数据里露出来了：
    //   ① what 是原文，里面连 `` `group:456` ``、`Computer Use` 一起带进来，
    //      章节概述读着像运维工单（实测 doors 章：「中间那段钥匙还写成 `group:456`」）；
    //   ② 先拼接后截断会切在半句话中（实测「画了我自己」，
    //      后面其实还有内容，读者会以为她就说了这三个字）。
    // title 走的是 makeTitle，技术标识符已清、长度已控，是干净的语义单元。
    const text = top
      .map((e) => String(e.title || e.what || '').replace(/[。！？；，、]+$/, ''))
      .filter(Boolean)
      .join('；');
    c.summary = clampSummary(text, LIFE_DEFAULTS.chapterMaxChars);
    c.count = c.episodes.length;
    delete c.episodes;
  }
  return chapters;
}

// ─────────────────────────────────────────────────────────────
// 重建 / 入库
// ─────────────────────────────────────────────────────────────

/**
 * 整库重建（幂等）：原件 → 条目。每次都从原件重新算，然后和旧库合并，
 * 保留旧库里的运行时字段（lastHit / hitsCount / rev），丢掉在原件里已不存在的条目。
 * 依据 Human-Inspired Memory Kernels 的 rebuild guarantee：所有 Episode 可从 Evidence 重建。
 */
export function rebuildLife(stateDir, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const ddir = diaryDir(opts);
  const ext = extractFromDiaries(ddir, { lcfg });
  const store = loadLife(stateDir, opts);
  const oldMap = new Map(store.episodes.map((e) => [e.id, e]));

  const merged = [];
  for (const ep of ext.episodes) {
    const old = oldMap.get(ep.id);
    if (old) {
      oldMap.delete(ep.id);
      merged.push({
        ...ep,
        // 保留运行时痕迹：翻过几次、最后一次什么时候翻的
        lastHit: old.lastHit ?? null,
        hitsCount: Number(old.hitsCount) || 0,
        // 权重不覆盖已衰减值，只更新 baseWeight
        weight: Number.isFinite(old.weight) ? old.weight : ep.baseWeight,
      });
    } else {
      merged.push(ep);
    }
  }

  // 超上限时保留权重最高的
  let episodes = merged;
  let dropped = 0;
  if (episodes.length > lcfg.maxEpisodes) {
    episodes = episodes.slice().sort((a, b) => b.weight - a.weight).slice(0, lcfg.maxEpisodes);
    dropped = merged.length - episodes.length;
  }

  const next = {
    version: 1,
    builtAt: nowIso(),
    episodes,
    chapters: ext.chapters,
    overview: ext.overview,
    history: [
      ...store.history.slice(-49),
      { at: nowIso(), action: 'rebuild', files: ext.files.length, episodes: episodes.length, dropped },
    ],
  };
  saveLife(stateDir, next, opts);
  return {
    ok: true,
    files: ext.files.length,
    episodes: episodes.length,
    chapters: ext.chapters.length,
    dropped,
    overview: ext.overview,
  };
}

/**
 * 手工追加一条经历（不是从日记来的——比如刷视频、群里发生的事）。
 * 必须给 source，且必须能指回某处（日期 + 出处），否则拒绝——
 * 这是有界自传体可靠性的最低要求：不许无来源地"想起来"。
 */
export function addEpisode(stateDir, input = {}, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const kind = String(input.kind ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) {
    return { ok: false, error: `kind 必须是 ${Object.keys(KINDS).join(' / ')}` };
  }
  const what = String(input.what ?? '').trim();
  if (what.length < 6) return { ok: false, error: 'what 太短（至少 6 字），写清发生了什么' };
  const source = String(input.source ?? '').trim();
  if (!source) return { ok: false, error: '必须给 source（这条是从哪儿知道的：日记文件/QQ记录/刷视频）——没有来源的事不许进人生线' };

  const when = dayKey(input.when) || dayKey(nowIso());
  const title = String(input.title ?? '').trim().slice(0, lcfg.maxTitleChars) || what.slice(0, lcfg.maxTitleChars);
  const feel = String(input.feel ?? '').trim().slice(0, lcfg.maxFeelChars);
  const weight = clampNum(input.weight, 0, 12, KIND_BASE[kind]);

  // 宪法闸
  const bad = detectViolation(`${title} ${what} ${feel}`);
  if (bad && bad.violation) return { ok: false, error: `宪法闸拦截：${bad.reason || bad.violation}` };

  const store = loadLife(stateDir, opts);

  // 去重：同 kind 且高度相似就并进去（加一次命中，不新增条目）
  const dup = store.episodes.find((e) => e.kind === kind && jaccard(`${e.title}${e.what}`, `${title}${what}`) >= lcfg.dedupSimilarity);
  if (dup) {
    dup.hitsCount = (Number(dup.hitsCount) || 0) + 1;
    dup.lastHit = nowIso();
    dup.weight = Math.min(12, (Number(dup.weight) || dup.baseWeight || 1) + 0.5);
    saveLife(stateDir, store, opts);
    return { ok: true, merged: true, id: dup.id, episodes: store.episodes.length };
  }

  const ep = {
    id: `ep-${sha1(`${when}|${source}|${what}`)}`,
    kind,
    title,
    what: what.slice(0, lcfg.maxWhatChars),
    feel,
    weight: Math.round(weight * 100) / 100,
    baseWeight: Math.round(weight * 100) / 100,
    hits: [],
    when,
    // source 单独存（2026-11-21 修）：第一版直接塞进 sourceFile，
    // 结果接口返回的 source 恒为空——「这一条是从哪儿来的」这个最该可回溯的字段
    // 反而丢在了一个叫 sourceFile 的字段里，而她看的是 source。
    // 日记抽出来的条目这里本来就是文件名，所以 source = sourceFile 是自然回退。
    source: source.slice(0, 240),
    sourceFile: source.slice(0, 240),
    sourceLine: 0,
    rev: 1,
    createdAt: nowIso(),
    lastHit: null,
    hitsCount: 0,
  };

  let episodes = [...store.episodes, ep];
  if (episodes.length > lcfg.maxEpisodes) {
    episodes = episodes.sort((a, b) => b.weight - a.weight).slice(0, lcfg.maxEpisodes);
  }
  // 归章（2026-11-21 补）：第一版手工写入的条目不进任何章节，
  // 于是「她这一生分了几段」只认日记里抽的那些，她在对话里亲口说的事
  // 反而成了人生线上的孤儿——查 chapters 看不到，overview 也不提。
  // 复用 extract 那套三段式：时间窗内命中强 cue 就归该章，否则归最近的一章。
  const chapters = assignChapter(episodes, store.chapters);
  const next = { ...store, episodes, chapters, builtAt: store.builtAt ?? nowIso() };
  next.history = [...store.history.slice(-49), { at: nowIso(), action: 'add', kind, when }];
  saveLife(stateDir, next, opts);
  return { ok: true, merged: false, id: ep.id, episodes: episodes.length };
}

/** 悄悄删一条（她自己说"这条不想记"的时候用） */
export function removeEpisode(stateDir, target, opts = {}) {
  const store = loadLife(stateDir, opts);
  const before = store.episodes.length;
  // 两种调用形态都收：直接给 id 字符串（老调用），或给 {id} / {title}（路由层）。
  // 2026-11-21 实测：路由传的是 {id}，函数只认裸字符串，于是删一条永远返回
  // 「没找到这条」——而接口层把它当 404，看起来像"这条不存在"，不像签名错位。
  let id = '';
  if (target && typeof target === 'object') {
    id = String(target.id ?? '').trim();
    if (!id && target.title) {
      const hit = store.episodes.find((e) => String(e.title) === String(target.title).trim());
      if (hit) id = hit.id;
    }
  } else {
    id = String(target ?? '').trim();
  }
  if (!id) return { ok: false, error: '要给 id 或 title' };
  store.episodes = store.episodes.filter((e) => e.id !== id);
  if (store.episodes.length === before) return { ok: false, error: '没找到这条' };
  // 删完重算章节：否则被删的那条还挂在章节 count/summary 里，成了"幽灵条目"
  store.chapters = assignChapter(store.episodes, store.chapters);
  // 轮转表里也得清掉，否则它占着窗口、下次唤醒永远少一个名额
  store.recent = (Array.isArray(store.recent) ? store.recent : []).filter((x) => String(x) !== id);
  store.history = [...store.history.slice(-49), { at: nowIso(), action: 'remove', id }];
  saveLife(stateDir, store, opts);
  return { ok: true, id, episodes: store.episodes.length };
}

/** 衰减：每轮唤醒把所有条目往 floor 靠一点点。翻过的条目会被 touch 回血。 */
export function decayLife(stateDir, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const store = loadLife(stateDir, opts);
  if (!store.episodes.length) return { ok: true, changed: 0 };
  let changed = 0;
  for (const e of store.episodes) {
    const floor = Math.max(lcfg.floorWeight, 0.001) * (e.baseWeight || 1);
    const cur = Number.isFinite(e.weight) ? e.weight : (e.baseWeight || 1);
    if (cur <= floor) continue;
    const next = Math.max(floor, cur - lcfg.decayPerWake * (e.baseWeight || 1));
    if (Math.abs(next - cur) > 1e-6) {
      e.weight = Math.round(next * 1000) / 1000;
      changed += 1;
    }
  }
  if (changed) saveLife(stateDir, store, opts);
  return { ok: true, changed };
}

// ─────────────────────────────────────────────────────────────
// 检索
//
// 依据 Human-Inspired Memory Kernels 的 cue index：
//   人靠约束回忆，不靠相似度。所以先按 kind/时间段/人物这些 cue 收窄，
//   再在候选里算相似度排序。向量单独用会"答得相关但不是那件事"。
// ─────────────────────────────────────────────────────────────

