/**
 * life-line-store.js — 人生线的存储：配置解析、目录、读写（从 life-line-lib 搬出）
 *
 * 由 scripts/codemod-extract.mjs 于 2026-12-11 从 src/life-line-lib.js 机械搬出：
 * 内容逐行保真，只去掉了公共缩进并给声明加了 `export `。要改逻辑请在这里改，别再搬回去。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { clampInt, clampNum } from './life-line-core.js';

export const LIFE_DEFAULTS = {
  enabled: true,
  // 条目总量硬上限。人生线不是流水账，超过这个数说明筛选器坏了。
  maxEpisodes: 600,
  // 每次召回注入几条
  injectTopN: 3,
  // 注入总字数预算（比 learning 的 420 稍大：经历带场景，砍太狠就剩标签）
  injectMaxChars: 560,
  // 低于这个权重不进线
  minWeight: 1,
  // 单条各字段字数上限
  maxTitleChars: 24,
  maxWhatChars: 160,
  maxFeelChars: 80,
  // 章节摘要的长度
  chapterMaxChars: 220,
  // 全期一览的长度
  overviewMaxChars: 180,
  // 召回最低相似度
  minScore: 0.18,
  // 关键词命中加成（2026-11-21 补）：见 keyHitRate 注释。
  // 1.2 的取法：sim 满格是 2.2，权重满格约 1.7，一条典型条目靠 sim 能到 0.9 左右。
  // 1.2 刚好够把"关键词全中但整句不像"的条目从第三名推到第一名，
  // 又不够把它从第十名直接翻上来——那种情况本来也不该翻。
  keyBoost: 1.2,
  // 关键词命中率到这个值，轮转折扣就全免。
  // 0.5 的含义：一半以上的实词都被这条命中 —— 她说的确实是这件事。
  keyBoostStaleFree: 0.5,
  // 有话题时的"算不算真想起这件事"的下限（2026-11-21 补）。
  // noiseFloor：jaccard 到这个值才算几条 bigram 真撞上，而不是"今天""我说"这类词巧合。
  // keyFloor：或者她明确提到了这条的核心实词（走 keyHitRate 通道）。
  // 两个值都做过实测标定：
  //   noiseFloor：0.026 / 0.036 是已确认的误报样本（"今天"撞"今天从头到尾"、
  //     "我说"撞"我说我不知道"），必须高于 0.036，取 0.05。
  //   keyFloor：正样本「烂账那件事」=0.25、「那个烂账的事你还放在心上吗」=0.333；
  //     负样本（"今天太阳好不好"、"他妈的说要走我不拦"）全是 0。
  //     取 0.2 —— 正样本有 25% 余量，负样本离闸门还差一大截，两边都不擦边。
  // 注意：这两个值是按**当前库 + 一组探针句**标定的，将来加经历后要复验，
  // 别当成普适常数。scripts/test-life-line.mjs 的 ⑩ 就是在守这条线。
  noiseFloor: 0.05,
  keyFloor: 0.2,
  // 相对闸：入选条目得分不得低于第一名 × relMix。
  // 为什么需要它：同一天连着十几轮唤醒，query（人设+情绪）几乎不变，
  // 绝对闸拦不住"同一批 top3 被反复念"——那不像回忆，像口头禅。
  // 0.92 而不是更低，是因为实测 top1 和 top3 差值只有 0.145（2.527 vs 2.382），
  // 差在 6% 以内；再放松就退化成"永远念三条"。
  relMix: 0.92,
  // 没话题（静默唤醒/群聊/无 currentText）时的相对闸，比 relMix 松：
  // 那时本来就是"随便想起几件事"，卡太死只剩一条，像脑子里只剩一件事。
  idleRelMix: 0.6,
  // 注入层面的去重（比 dedupSimilarity 严）：同一件事的两种写法别同时念
  injectDedup: 0.55,
  // 轮转：最近念过的条目扣分，recentWindow 控制记多少轮，recentPenalty 是第一名扣多少。
  // 0.9 的标定：实测同一 query 下 25 条候选的分数落在 1.4~2.4，
  // 相邻两位差约 0.15。窗口内每往前一位多扣 0.9/6=0.15，正好抵掉一位排序 ——
  // 刚念过的掉到后面，没念过的（哪怕本来第 7 名）有机会上来。
  // 再大就变成"强行轮播"：第 7 名跟当下话题毫不相干也会被推进 prompt。
  recentWindow: 6,
  recentPenalty: 0.9,
  // 衰减：太久没被翻到的条目慢慢退到后台（但不删除）
  decayPerWake: 0.008,
  floorWeight: 0.15,
  // 去重
  dedupSimilarity: 0.72,
  // 重建时最多读多少天的日记（0=不限）
  rebuildMaxDays: 0,
};

/**
 * 四类筛选权重 —— 完全按老大 2026-11-21 的四选来的，不自己加码。
 * weight 是这个 kind 的**基础分**，条目自己的 signal 分再叠上去。
 */
export function resolveLifeConfig(cfg = {}) {
  const raw = (cfg && typeof cfg.lifeLine === 'object' && cfg.lifeLine) || {};
  return {
    enabled: raw.enabled !== false,
    maxEpisodes: clampInt(raw.maxEpisodes, 20, 5000, LIFE_DEFAULTS.maxEpisodes),
    injectTopN: clampInt(raw.injectTopN, 1, 10, LIFE_DEFAULTS.injectTopN),
    injectMaxChars: clampInt(raw.injectMaxChars, 120, 3000, LIFE_DEFAULTS.injectMaxChars),
    minWeight: clampNum(raw.minWeight, 0, 20, LIFE_DEFAULTS.minWeight),
    maxTitleChars: clampInt(raw.maxTitleChars, 8, 60, LIFE_DEFAULTS.maxTitleChars),
    maxWhatChars: clampInt(raw.maxWhatChars, 40, 500, LIFE_DEFAULTS.maxWhatChars),
    maxFeelChars: clampInt(raw.maxFeelChars, 20, 300, LIFE_DEFAULTS.maxFeelChars),
    chapterMaxChars: clampInt(raw.chapterMaxChars, 60, 800, LIFE_DEFAULTS.chapterMaxChars),
    overviewMaxChars: clampInt(raw.overviewMaxChars, 60, 800, LIFE_DEFAULTS.overviewMaxChars),
    minScore: clampNum(raw.minScore, 0, 1, LIFE_DEFAULTS.minScore),
    keyBoost: clampNum(raw.keyBoost, 0, 3, LIFE_DEFAULTS.keyBoost),
    keyBoostStaleFree: clampNum(raw.keyBoostStaleFree, 0.1, 1, LIFE_DEFAULTS.keyBoostStaleFree),
    noiseFloor: clampNum(raw.noiseFloor, 0, 0.5, LIFE_DEFAULTS.noiseFloor),
    keyFloor: clampNum(raw.keyFloor, 0.05, 1, LIFE_DEFAULTS.keyFloor),
    relMix: clampNum(raw.relMix, 0, 1, LIFE_DEFAULTS.relMix),
    idleRelMix: clampNum(raw.idleRelMix, 0, 1, LIFE_DEFAULTS.idleRelMix),
    injectDedup: clampNum(raw.injectDedup, 0.3, 1, LIFE_DEFAULTS.injectDedup),
    recentWindow: clampInt(raw.recentWindow, 0, 50, LIFE_DEFAULTS.recentWindow),
    recentPenalty: clampNum(raw.recentPenalty, 0, 3, LIFE_DEFAULTS.recentPenalty),
    decayPerWake: clampNum(raw.decayPerWake, 0, 0.1, LIFE_DEFAULTS.decayPerWake),
    floorWeight: clampNum(raw.floorWeight, 0, 1, LIFE_DEFAULTS.floorWeight),
    dedupSimilarity: clampNum(raw.dedupSimilarity, 0.3, 1, LIFE_DEFAULTS.dedupSimilarity),
    rebuildMaxDays: clampInt(raw.rebuildMaxDays, 0, 3650, LIFE_DEFAULTS.rebuildMaxDays),
  };
}

// ─────────────────────────────────────────────────────────────
// 路径
// ─────────────────────────────────────────────────────────────

export function diaryDir(opts = {}) {
  if (opts.diaryDir) return opts.diaryDir;
  const worldId = String(opts.worldId || 'default');
  return path.join(os.homedir(), '.dsh', 'worlds', worldId, 'diary');
}

export function storeFile(stateDir, opts = {}) {
  const base = opts.storeFile
    ? opts.storeFile
    : path.join(String(stateDir || '.'), 'life-line', 'store.json');
  return base;
}

// ─────────────────────────────────────────────────────────────
// 读写存储
// ─────────────────────────────────────────────────────────────

export const EMPTY_STORE = () => ({
  version: 1,
  builtAt: null,
  episodes: [],
  chapters: [],
  overview: '',
  history: [],
  // 轮转纪律（2026-11-21）：每轮记住念过谁，下一次尽量换人。
  // 不进 episodes，因为它是"会话态"不是"经历本身"——重建不该把它抹掉，
  // 但把它塞进条目里又会污染条目 schema。
  recent: [],
});

export function loadLife(stateDir, opts = {}) {
  const f = storeFile(stateDir, opts);
  try {
    const raw = fs.readFileSync(f, 'utf8');
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return EMPTY_STORE();
    return {
      version: 1,
      builtAt: obj.builtAt ?? null,
      episodes: Array.isArray(obj.episodes) ? obj.episodes : [],
      chapters: Array.isArray(obj.chapters) ? obj.chapters : [],
      overview: typeof obj.overview === 'string' ? obj.overview : '',
      history: Array.isArray(obj.history) ? obj.history : [],
      recent: Array.isArray(obj.recent) ? obj.recent : [],
    };
  } catch {
    return EMPTY_STORE();
  }
}

export function saveLife(stateDir, store, opts = {}) {
  const f = storeFile(stateDir, opts);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, f);
  return f;
}

// ─────────────────────────────────────────────────────────────
// 从日记原件抽取（Evidence → Episodes）
//
// 抽取原则（Human-Inspired Memory Kernels）：
//   · 原件永不被 LLM 直接查 —— 这里也不查，纯规则。
//   · Episode 必须能指回 sourceFile + sourceLine，指不回就丢。
//   · 可确定性重建：同样的原件跑两遍得同样的条目（不含随机、不含时间戳）。
// ─────────────────────────────────────────────────────────────

// 2026-12-11：CUE_TIME_WORDS / CUE_KIND_WORDS 与 parseCues 一起留在 life-line-lib.js
// （搬存储层时按行区间切，误把它们卷进了这里；两个表只有检索用，放存储层是错位）。
