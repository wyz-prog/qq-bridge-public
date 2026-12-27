#!/usr/bin/env node
/**
 * 兴趣锚点自我生长（2026-12-20）。
 *
 * 为什么需要它：锚点原来写在 derive-interest-seeds.mjs 的常量里，加一个就要人手改代码。
 * 她每天写日记，主题会自己变；锚点跟不上，pickTheme 就会一直用旧词。
 *
 * 做法（中文无监督新词发现的标准三件套，不调模型、零 token、可复现）：
 *   ① PMI（点互信息，多字词按各切分取最小值）——判"这几个字是不是粘成一个词"；
 *   ② 右/左邻接熵（越小 = 总粘在固定上下文里，越大 = 能自由搭配）——判"它是不是独立成词"；
 *   ③ 跨天文档频次 df——判"这是不是一个持续的主题"，而不是某天一口气写了很多。
 * 纯 n-gram 频次为什么不行（2026-12-20 实测）：抽出来前几名是「一句」「是我」「了一」，
 * 全是虚词碎片——它们频次高，但 PMI 低、邻接熵也低，三道闸一过就滤掉了。
 *
 * 生长与退场（全自动，不需要人加锚点）：
 *   · df ≥ 4 天且 f ≥ 8 且过 PMI/熵闸 → 转正为 auto 锚点；
 *   · auto 锚点最多 8 个；auto 锚点连续 14 天在她日记里 0 命中 → 自动退场（人工锚点永不删）。
 *
 * 用法：node scripts/interest-anchor-grow.mjs [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORLD = process.env.XIAOJI_WORLD_DIR || '/home/user/.dsh/worlds/default';
const DIARY = path.join(WORLD, 'diary');
const OUT = path.join(ROOT, 'state', 'interest-anchors.json');
// 人工锚点已覆盖的词（由 derive-interest-seeds.mjs 每次重算时落盘）：auto 要避开它们，
// 否则「群里」会被自动长出来、又被人锚点去重掉，白占一个 auto 额度。
const MANUAL = path.join(ROOT, 'state', 'interest-manual-words.json');
const DRY = process.argv.includes('--dry-run');

const LOOKBACK_DAYS = 14;      // 只看最近 14 天日记：兴趣要新鲜的，不要陈年主题
const MIN_F = 8;               // 总频次下限
const MIN_DF = 4;              // 跨天：出现在至少 4 篇不同日记里（最强的"真兴趣"信号）
const MIN_PMI = 4;             // bit。两字块 PMI 一般 0~12，4 以下多半是虚词组合
const MIN_ENTROPY = 1.2;       // 左右邻接熵取小值：低于它说明总跟固定的字搭配
const MAX_AUTO = 8;            // auto 锚点上限（人工锚点不占这个额度）
const RETIRE_DAYS = 14;        // auto 锚点连续这么多天 0 命中就退场

const STOP_CHARS = new Set('的了是我你他她它我们你们他们这那哪个一不有在和就也很还都又再才只被把给跟对从向于以及之其因此而且但是如果并且所以因为可以没有就是什么怎么这个那个现在今天明天昨天时候自己觉得知道一样不是有点这样那样东西事情感觉应该已经还有然后其实一句一次出来有人日子来的说的说不'.split(''));
const STOP_HEADS = new Set('的了是在和就也很都又再才只被把给跟对从向于以及之其因此而且但是如果并且所以因为'.split(''));
// 词级黑名单：这些词能过 PMI/邻接熵（确实是真词），但当"兴趣"毫无信息——
// 时间词、泛指词、人称。2026-12-20 首跑候选里「中午」「晚上」占了前几名，就是缺这层。
const WORD_STOP = new Set([
  '中午', '晚上', '早上', '上午', '下午', '半夜', '凌晨', '今天', '明天', '昨天', '后天', '前天',
  '小时', '分钟', '一会', '现在', '刚才', '最近', '以后', '以前', '当时', '那天', '这天', '几天',
  '东西', '事情', '时候', '地方', '意思', '感觉', '样子', '办法', '问题', '情况', '关系',
  '自己', '我们', '他们', '你们', '她们', '大家', '别人', '有人',
  '可以', '没有', '什么', '怎么', '这个', '那个', '这样', '那样', '不是', '就是',
  '还是', '但是', '因为', '所以', '如果', '已经', '还有', '然后', '其实', '不过', '而且',
  '起来', '出来', '过来', '下来', '上来', '回来', '看见', '知道', '觉得', '应该', '需要',
  '一次', '一句', '一遍', '一点', '一半', '一直', '一起', '一天', '两天', '三天'
]);

const readDiaries = (days = LOOKBACK_DAYS) => {
  try {
    const files = fs.readdirSync(DIARY).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().slice(-days);
    return files.map((f) => ({ day: f.slice(0, 10), text: fs.readFileSync(path.join(DIARY, f), 'utf8') }));
  } catch {
    return [];
  }
};

// 按标点/空白/符号断句，只留汉字——英文数字出现在跨天统计里基本都是代码/路径，不是主题。
const sentencesOf = (text) => String(text || '')
  .split(/[\n\r，。、；：！？…—\-"'（）()《》【】\[\]{}|\\/<>+*=~`#$%^&,.;:!?]+/)
  .map((s) => s.replace(/[^\u4e00-\u9fa5]/g, ''))
  .filter((s) => s.length >= 2);

const entropy = (counts, total) => {
  let h = 0;
  for (const c of counts.values()) {
    const p = c / total;
    if (p > 0) h -= p * Math.log2(p);
  }
  return h;
};

const manualWords = () => {
  try {
    const j = JSON.parse(fs.readFileSync(MANUAL, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
};

/**
 * 从若干篇日记里抽候选主题词。纯函数，便于测试（不读盘、不写盘）。
 * @param {{day:string,text:string}[]} diaries
 * @returns {{word:string,f:number,df:number,pmi:number,h:number}[]}
 */
export function extractCandidates(diaries, opts = {}) {
  const {
    minF = MIN_F, minDf = MIN_DF, minPmi = MIN_PMI, minEntropy = MIN_ENTROPY, limit = 40,
    exclude = []
  } = opts;
  if (!Array.isArray(diaries) || diaries.length < 2) return [];

  const allText = diaries.map((d) => sentencesOf(d.text).join('')).join('');
  const N = allText.length;
  if (!N) return [];
  const charCount = new Map();
  for (const ch of allText) charCount.set(ch, (charCount.get(ch) || 0) + 1);
  const pChar = (ch) => (charCount.get(ch) || 0) / N;

  const freq = new Map();
  const left = new Map();
  const right = new Map();
  const docHit = new Map();
  for (const d of diaries) {
    const s = sentencesOf(d.text).join('');
    const seenHere = new Set();
    for (let n = 2; n <= 4; n += 1) {
      for (let i = 0; i + n <= s.length; i += 1) {
        const w = s.slice(i, i + n);
        freq.set(w, (freq.get(w) || 0) + 1);
        if (!seenHere.has(w)) { seenHere.add(w); docHit.set(w, (docHit.get(w) || 0) + 1); }
        const l = s[i - 1];
        const r = s[i + n];
        if (l) { if (!left.has(w)) left.set(w, new Map()); left.get(w).set(l, (left.get(w).get(l) || 0) + 1); }
        if (r) { if (!right.has(w)) right.set(w, new Map()); right.get(w).set(r, (right.get(w).get(r) || 0) + 1); }
      }
    }
  }

  const pmiOf = (w) => {
    const fw = freq.get(w) || 0;
    if (!fw) return 0;
    const p = fw / N;
    // 多字词按"每个切分点取最小值"（标准做法：一个词的所有内部切分都要够粘）
    if (w.length === 2) {
      const denom = pChar(w[0]) * pChar(w[1]);
      return denom > 0 ? Math.log2(p / denom) : 0;
    }
    let min = Infinity;
    for (let k = 1; k < w.length; k += 1) {
      const a = freq.get(w.slice(0, k)) || 0;
      const b = freq.get(w.slice(k)) || 0;
      if (!a || !b) return 0; // 子串没出现过 → 没有统计意义
      const denom = (a / N) * (b / N);
      if (denom <= 0) return 0;
      min = Math.min(min, Math.log2(p / denom));
    }
    return Number.isFinite(min) ? min : 0;
  };

  const cands = [];
  for (const [w, f] of freq) {
    if (f < minF) continue;
    const df = docHit.get(w) || 0;
    if (df < minDf) continue;
    if (w.length < 2 || w.length > 4) continue;
    if ([...w].some((c) => STOP_CHARS.has(c))) continue;
    if (STOP_HEADS.has(w[0])) continue;
    if (WORD_STOP.has(w)) continue;
    const lc = left.get(w) || new Map();
    const rc = right.get(w) || new Map();
    const lTotal = [...lc.values()].reduce((a, b) => a + b, 0);
    const rTotal = [...rc.values()].reduce((a, b) => a + b, 0);
    if (!lTotal || !rTotal) continue;
    const h = Math.min(entropy(lc, lTotal), entropy(rc, rTotal));
    if (h < minEntropy) continue;
    const pmi = pmiOf(w);
    if (pmi < minPmi) continue;
    cands.push({ word: w, f, df, pmi: Number(pmi.toFixed(2)), h: Number(h.toFixed(2)) });
  }
  cands.sort((a, b) => b.df * b.f * b.pmi - a.df * a.f * a.pmi);

  // 去包含：长词优先（「锅边给你留着」优先于「锅边」）；并避开人工锚点已覆盖的词
  const picked = [];
  for (const c of cands) {
    if (exclude.some((m) => m === c.word || m.includes(c.word) || c.word.includes(m))) continue;
    if (picked.some((p) => p.word.includes(c.word) || c.word.includes(p.word))) continue;
    picked.push(c);
    if (picked.length >= limit) break;
  }
  return picked;
}

function main() {
  const diaries = readDiaries();
  if (!diaries.length) {
    console.log('[anchor-grow] 没读到日记，本次不生长（不清空已有锚点）');
    return;
  }
  const picked = extractCandidates(diaries, { exclude: manualWords() });
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);

  const prev = (() => {
    try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return null; }
  })();
  const prevAuto = Array.isArray(prev?.auto) ? prev.auto : [];

  // 已有 auto 锚点：这次语料里还命中吗？0 命中只更新 lastHitDay 的"最后命中日"不动，
  // 连续 RETIRE_DAYS 天没命中就退场。
  const auto = prevAuto
    .filter((a) => a && a.word)
    .map((a) => {
      const hit = picked.find((p) => p.word === a.word)
        || picked.find((p) => (a.match || []).includes(p.word));
      return { ...a, lastHitDay: hit ? day : (a.lastHitDay || day), lastF: hit ? hit.f : 0 };
    })
    .filter((a) => {
      const last = Date.parse(`${a.lastHitDay}T00:00:00Z`) || 0;
      return now - last <= RETIRE_DAYS * 864e5;
    });

  const haveWords = new Set([...auto.flatMap((a) => a.match || []), ...auto.map((a) => a.word)]);
  const fresh = picked.filter((p) => !haveWords.has(p.word) && !auto.some((a) => a.word === p.word));
  for (const p of fresh) {
    if (auto.length >= MAX_AUTO) break;
    auto.push({
      word: p.word, match: [p.word], auto: true, since: day, lastHitDay: day,
      lastF: p.f, df: p.df, pmi: p.pmi, entropy: p.h
    });
  }

  const out = {
    _note: '兴趣锚点的自动生长结果。由 scripts/interest-anchor-grow.mjs 按日记统计生成（PMI+左右邻接熵+跨天共现，零模型调用）。auto=true 的是自动长出来的，人工锚点不在这个文件里。',
    _derivedAt: now,
    _lookbackDays: LOOKBACK_DAYS,
    _gates: { MIN_F, MIN_DF, MIN_PMI, MIN_ENTROPY, MAX_AUTO, RETIRE_DAYS },
    candidates: picked.slice(0, 20),
    auto
  };

  if (DRY) {
    console.log(JSON.stringify(out, null, 1));
    return;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`[anchor-grow] 候选 ${picked.length} 个 · auto 锚点 ${auto.length} 个（上限 ${MAX_AUTO}）→ ${OUT}`);
  for (const a of auto) console.log(`  auto  ${a.word}（f=${a.lastF} df=${a.df} pmi=${a.pmi} h=${a.entropy}）`);
}

const runAsScript = process.argv[1]
  && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
