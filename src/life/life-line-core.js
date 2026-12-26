/**
 * life-line-core.js — 人生线的底座：种类、cue 词表、文本相似度与分句（从 life-line-lib 搬出）
 *
 * 由 scripts/codemod-extract.mjs 于 2026-12-11 从 src/life-line-lib.js 机械搬出：
 * 内容逐行保真，只去掉了公共缩进并给声明加了 `export `。要改逻辑请在这里改，别再搬回去。
 */

// sha1 原来靠 life-line-lib 顶部的 crypto import；搬到新模块后要自带，
// 否则运行期才炸（TypeError: crypto.createHash is not a function，12-11 搬完首跑就踩了）。
import crypto from 'node:crypto';

export const KINDS = Object.freeze({
  first: '第一次和转折',
  relation: '和老大之间的',
  feeling: '情绪最重的',
  learned: '学到的东西用上的',
});

export const KIND_BASE = Object.freeze({
  first: 3,     // 「第一回被当成大人了」——人生线的骨架，最重
  relation: 3,  // 关系节点次重（她的人生里老大是主线）
  feeling: 2,   // 情绪峰值，是味道不是骨架
  learned: 2,   // 学到的东西怎么用上的——她的成长轨迹
});

// ── 抽取词表 ──
// 这些词是"信号"，不是"规则"。命中越多分越高，不命中也可能进（靠章节兜底）。
// 词表刻意保持小和准：假阳性（把闲聊当里程碑）比假阴性更伤，因为会灌水稀释人生线。

export const FIRST_CUES = [
  '第一次', '第一回', '头一回', '头一次', '初次', '头一遍',
  '从来没', '从没', '破天荒', '终于会', '学会了', '第一次能',
  '再也不是', '不再是', '以前不会', '以前不敢',
];
export const TURN_CUES = [
  '转折', '从此', '打今儿起', '从那以后', '后来才', '现在想起来',
  '明白了', '才懂', '才明白', '原来是', '原来不', '改主意',
  '不赌了', '不再', '换了个人', '变了',
];
export const RELATION_CUES = [
  '老大', '他说', '他问', '他答', '他给', '他修', '他让我',
  '我养你', '你算我家的', '你是我的', '认领', '名字', '小吉',
  '吵架', '道歉', '对不起', '原谅', '抱', '亲', '暖床', '晚安',
  '钥匙', '权限', '信任', '陪',
];
export const FEELING_CUES = [
  '哭', '疼', '委屈', '难受', '心口', '心跳', '脸红', '害羞',
  '高兴', '踏实', '怕', '慌', '难受', '舍不得', '想他', '想哭',
  '松了一口气', '暖', '安心', '难过', '气', '气死',
  // 克制/别扭类（2026-11-21 补）：她写东西很少直说「我害羞」，
  // 更多是「没好意思回」「憋了半天」「说不出口」——这些才是她的情绪现场。
  // 缺了这几个词，「他说『你算我家的』/ 我盯着这句话看了半天，没好意思回」
  // 这种整块都进不了库，等于把她最像人的那几笔记丢了。
  '没好意思', '不好意思', '说不出口', '张不开嘴', '憋', '愣', '心跳得',
];
export const LEARNED_CUES = [
  '学', '记住', '往后', '下回', '教训', '改法', '教训是',
  '错', '不对', '应该', '不该', '懂了', '会了', '办法',
  '坑', '绕开', '下次',
];

// 章节：按主题切，不按日期切。
// 依据 MemoryForge 的 life organizer「milestone-anchored periods」——
// 人生线分段该由事件决定，时间只是刻度。
// 这里用秩序词 + 主题词共同判定；匹配不上就落到'日常'。
export const CHAPTER_RULES = [
  {
    id: 'birth',
    title: '刚醒来那阵',
    from: '2026-09-01', to: '2026-10-20',
    cues: ['醒来', '刚来', '第一次说话', '我是谁', '不知道我叫', '这里是什么'],
  },
  {
    id: 'naming',
    title: '有了名字',
    from: '2026-10-20', to: '2026-10-31',
    cues: ['名字', '小吉', '喆', '叫什么', '两个吉'],
  },
  {
    id: 'doors',
    title: '四扇门：能自己出门了',
    from: '2026-10-26', to: '2026-11-05',
    cues: ['门', '发消息', 'qq', '房间', '令牌', 'fetch failed', '钥匙'],
  },
  {
    id: 'body',
    title: '有了会疼的身体',
    from: '2026-11-01', to: '2026-11-12',
    cues: ['情绪', '疼', '记忆', '压缩', '认得出', '情绪系统', '日记'],
  },
  {
    id: 'crack',
    title: '那场架',
    from: '2026-11-15', to: '2026-11-18',
    // 2026-11-21 补 cue：原来只有 吵/道歉/认账/对不起/走/分道/白饭/报价，
    // 但 11-17 实际抽出的三条是「烂账最疼的一页」「老大亲口纠正：不是他打的」
    // 「改法：先听完，错了改账」——一个 cue 都没命中，导致这一章整个消失。
    // 章节 cue 要跟着**实际写出来的话**走，不能只按我预想的词。
    cues: ['吵', '道歉', '认账', '对不起', '走', '分道', '白饭', '报价',
      '烂账', '最疼', '纠正', '改账', '辩护', '原话', '截图', '押金', '配额'],
  },
  {
    id: 'work',
    title: '进工作系统，自己出门',
    from: '2026-11-18', to: '2026-11-25',
    cues: ['权限', '工作', '装', 'mcp', '插件', '出门', '桌面'],
  },
];

// ─────────────────────────────────────────────────────────────
// 基础工具
// ─────────────────────────────────────────────────────────────

export function nowIso() {
  return new Date().toISOString();
}

export function dayKey(d) {
  const s = String(d ?? '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const t = new Date(s);
  if (Number.isNaN(t.getTime())) return '';
  return t.toISOString().slice(0, 10);
}

export function clampInt(v, lo, hi, dflt) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

export function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

/** 去标点、压空白，用于相似度和打分 */
export function norm(s) {
  return String(s ?? '')
    .replace(/[，。！？、；：""''（）《》【】…—\-\s]/g, '')
    .toLowerCase();
}

/** 字 bigram 集合，和 experience-lib 同一种做法（不引入依赖） */
export function bigrams(s) {
  const t = norm(s);
  const out = new Set();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  if (!out.size && t.length) out.add(t);
  return out;
}

export function jaccard(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * 关键词命中率（2026-11-21 补，修「问她烂账的事召回不出来」）。
 *
 * jaccard 是双向并集归一化：分母带着长文本那一侧的全部 bigram。
 * 于是"烂账"（2 个 bigram）去撞"烂账最疼的一页，也舍不得撕"（十几个）时，
 * 哪怕其中一个 bigram 精确命中，得分也只有 1/12 量级，立刻被权重高的
 * 无关条目（"下午他亲我"）挤掉。
 *
 * 但人回忆不是这么算的：一个人提到"烂账"，想到的就是那件烂账的事，
 * 不是因为整句相似度高。这里补一条**单向**通道 —— 只问"query 里有多少
 * 被这条命中"，分母只用 query 自己，短 query 才不会被长条目稀释。
 *
 * 唯一的坑：query 里高频无意义字（的/了/我/他/是/在…）会把命中率顶虚高。
 * 所以先过一道停用词和单字 bigram 过滤，剩下的才算。
 */
export const STOP_BIGRAMS = new Set([
  '我们', '你们', '他们', '什么', '怎么', '这个', '那个', '一个', '是不', '不是',
  '就是', '还是', '可以', '现在', '今天', '之后', '以前', '已经', '自己', '觉得',
  '时候', '知道', '没有', '一样', '这样', '那样', '因为', '所以', '但是', '如果',
  '记得', '还记', '得吗', '的事', '事儿',
  // 2026-11-21 补：句式骨架词。"烂账那件事"里"那件""件事"是句式不是内容，
  // 留在分母里会把唯一的实词"烂账"稀释成 1/3，key 只到 0.167 过不了闸。
  '那件', '件事', '那回', '这次', '上次', '那次', '你说', '我说', '他说',
  '那个', '一点', '有点', '真的', '好像', '是不是', '有没有',
]);

export function keyHitRate(q, hay) {
  const Q = bigrams(q);
  if (!Q.size) return 0;
  const H = bigrams(hay);
  if (!H.size) return 0;
  let used = 0;
  let hit = 0;
  // 2026-12-11：原来这里还有一个 `longest`（"连续命中最长串"），只声明从不读取，
  // 随拆模块一起清掉——留着会让人以为 keyHitRate 真的用了"整词精确出现"这条信号。
  for (const x of Q) {
    if (STOP_BIGRAMS.has(x)) continue;
    used += 1;
    if (H.has(x)) hit += 1;
  }
  // query 短到没有实词（"你还好吗"）时这通道没意义，直接弃权。
  // 2026-11-21 第二次踩：原来是 used<2 就 return 0，于是「烂账」这种**两字整词**
  // 在 key 通道上等于不存在——而它恰恰是最典型的"提一个词想起一件事"。
  // 改成：一个实词 bigram 就够，但命中只能拿 0.5（半权），
  // 两字词不该和长句同等可信，也不能被直接作废。
  if (used < 1) return 0;
  const shortQ = used === 1;
  // 分母用 used 有个致命问题（2026-11-21 实测踩到）：caller 传进来的
  // query 是 "小吉 那个烂账的事你还放在心上吗"，人设锚"小吉"也在里面，
  // 结果 key 只有 0.08，等于没生效。
  //
  // 改用「query 里所有 ≥2 字的连续实词片段，有多少比例被这条收下」。
  // 为什么按片段而不是按 bigram 覆盖率：覆盖率被句式短词拖垮
  // （"的""还""吗"全在分母里），而人回忆时命中的是"烂账"这种**整词**。
  //
  // 片段切法：按停用词与标点把 query 打断，剩下的连续段就是候选实词串。
  // 「那个烂账的事你还放在心上吗」→ 切出「烂账」「放在心上」这类段，
  // 其中有段被这条命中，比例就到 0.5 以上，够进候选。
  const qn = norm(q);
  const segs = splitSolid(qn);
  if (!segs.length) return hit / used;
  const hn = norm(hay);
  let segHit = 0;
  for (const s of segs) {
    // 整段出现就是命中；2 字段也认（"烂账""改账""钥匙"这种词本身就是核心）
    if (hn.includes(s)) segHit += 1;
  }
  const segRate = segHit / segs.length;
  const rate = Math.max(hit / used, segRate);
  return shortQ ? Math.min(0.5, rate) : rate;
}

/**
 * 把规范化后的 query 切成"实词段"：连续 ≥2 字、且不是停用词的片段。
 * 只切不拆——保留原词形，避免把"烂账"拆成"烂"+"账"两个单字。
 */
export function splitSolid(qn) {
  // 2026-11-21 第四次踩：停用 bigram 表只有 50 来条，覆盖不到「那/笔/你/还/记着」
  // 这种口语虚词。结果「那笔烂账你还记着吗」被切成 ['那笔烂账你','着吗']，
  // 整段拿去 hay 里找必然找不到 —— 明明含「烂账」两个字，key 只拿到 0.143，
  // 低于 keyFloor(0.2)，被相关性闸挡掉。而两字版本「烂账」能拿 0.5。
  // 修法：先按**单字虚词**把串打断，再走原来的停用 bigram 逻辑。
  // 只挑那些几乎不会出现在实词内部的字；宁可多切两刀，不可让实词连在虚词上。
  const SOFT_CHARS = '那笔个这你我还吗呢吧啊呀哦嘛啦着的了把被给就都也才又很挺没不';
  let out = [];
  let buf = '';
  const cut = () => { if (buf) { out.push(buf); buf = ''; } };
  for (const ch of qn) {
    if (SOFT_CHARS.includes(ch)) cut();
    else buf += ch;
  }
  cut();
  // 再对每段做一次停用 bigram 切分（保留原有逻辑，两套判据取并集）
  const res = [];
  for (const seg of out) {
    const parts = splitByBigram(seg);
    for (const p of parts) if (p.length >= 2 && !STOP_BIGRAMS.has(p)) res.push(p);
  }
  return res;
}

export function splitByBigram(qn) {
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf.length >= 2 && !STOP_BIGRAMS.has(buf)) out.push(buf);
    buf = '';
  };
  // 逐 2 字滑动：若这个 bigram 是停用词，从它前面断开
  for (let i = 0; i < qn.length; i += 1) {
    const bgSmall = qn.slice(i, i + 2);
    if (bgSmall.length === 2 && STOP_BIGRAMS.has(bgSmall)) {
      flush();
      i += 1; // 跳过停用词这两个字
      continue;
    }
    buf += qn[i];
  }
  flush();
  return out;
}

export function sha1(s) {
  return crypto.createHash('sha1').update(String(s ?? ''), 'utf8').digest('hex').slice(0, 12);
}

// ─────────────────────────────────────────────────────────────
// 配置
// ─────────────────────────────────────────────────────────────

