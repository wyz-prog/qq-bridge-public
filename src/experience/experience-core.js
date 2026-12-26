// 经验库 · 常量与纯工具（2026-12-11 从 experience-lib.js 拆出，只搬不改）
//
// 默认值、层级、容量上限、配置解析、bigram 相似度、重要度权重。
// 纯函数 + 常量，谁都可以 import 我，我不 import 任何人。

export const EXPERIENCE_DEFAULTS = {
  enabled: true,
  maxItems: 200,
  maxCharsPerField: 160,
  maxEvidenceChars: 240,
  // 存储容量的自主区间（2026-10-30）：她可以自己把 maxItems 往上调，
  // 但只能在 [minItemsFloor, maxItemsHardCap] 之间——存储可以长，注入不许长。
  minItemsFloor: 50,
  maxItemsHardCap: 1200,
  // 注入预算：每轮最多塞几条、总共多少字
  injectTopN: 3,
  injectMaxChars: 700,
  // 记忆区总预算：经验 + 【最近的我】+ 事实记忆 三块合计的硬顶。
  // 超出时只裁"经验"（那是参考，裁了只是少点建议），绝不裁事实记忆。
  memoryInjectBudgetChars: 2600,
  // 衰减：每次唤醒对本轮未命中的条目减一点；低于 floor 就淘汰
  decayPerWake: 0.02,
  floorWeight: 0.15,
  // 召回最低分，低于这个不注入（避免硬凑）
  minScore: 0.18,
  // 场景相似度硬下限（2026-11-27）：原来只卡总分，可总分里的权重项 w*0.35 自带
  // ≈0.175，minScore 0.18 等于「只要有一个 bigram 重叠就注入」。自动反刍上线后
  // 库会从 1 条长到几十条，这个口子会变成每轮硬塞一条不相干的经验，所以把
  // 「像不像」单独卡住——权重只代表这条经验可不可信，不该替相似度兜底。
  minSim: 0.3,
  // 2026-12-14 由 0.1 上调到 0.3：拒答基准里「Docker 端口被占用，容器起不来」命中了
  // 「对方嘴上说自己起不来、其实在硬撑」——命中字只有"起不来"，但连续汉字切出「起不」「不来」
  // 两个 bigram，让 minHits=2 与 minSim=0.1 同时踩线通过。扫参（26 条真症状 + 20 条对抗）：
  //   0.10~0.20 正例 26/26、拒答 16/20；0.25 17/20；0.30~0.50 正例仍 26/26、拒答 18/20（饱和）
  // LME 30 题检索复核：hit@1 73.3% / hit@5 93.3% / hit@10 96.7% 一字不差，只有证据会话覆盖
  // 88.1%→86.1%（k=10 第 10 位少一条）。所以取 0.3：拒答 +2 条、主指标不动、覆盖代价 2pp。
  // 再往上（0.4/0.5）没有收益，剩 2 条误答是别的原因（近义变体/零命中兜底通道）。
  // 光有一个 gram 撞上不算"像"（2026-12-12 拒答基准）：库里「一直」「失败」这种常见词
  // 会让完全无关的问题过闸；要求至少 2 个 gram 重合（极短问法 ≤3 个 gram 例外）。
  minHits: 2,
  // 零命中兜底（2026-12-12）：字面/语义都没召回时，若库里有一条"向量上最接近"的，
  // 且余弦 ≥ fallbackGate，就单独放行 1 条。理由见 ADR-0023：面板 500 轮里
  // 75% 的唤醒一条经验都没注入，而"她自己会想起来查"这条路径实测 0 次——
  // 检索是系统的责任，不该寄望模型自觉。
  // 门槛刻意低于 admitGate(0.50)：0.45 起步，用拒答基准（对抗样本）验证不误召回后再调。
  fallbackEnabled: true,
  fallbackGate: 0.45,
  historyMaxEntries: 1000,
  // 自省提示（2026-10-30）：多久提醒她"这次值得记一下"。
  // 概率 + 冷却双闸门——真人不是每句话都复盘，每轮都提就成噪音了。
  // 设 selfReflectProbability = 0 即可完全关掉（不影响她主动调用 qq_learn）。
  selfReflectProbability: 0.25,
  selfReflectMinGapMs: 1200000,
  // 写入去重（A 方案）：scene+action 的 bigram 语义相似度 >= 该值且 outcome 相同 → 视为同一条，reinforce 而非新增。
  dedupSimilarity: 0.6,
  // 精炼合并（B 方案）：相似度 >= 该值且 outcome 相同 → 聚成簇合并。
  refineSimilarity: 0.55,
  // 超限先试纯本地精炼再按价值淘汰（2026-12-04 C+B）。设 false 退回旧行为（直接淘汰）。
  refineOnOverflow: true,
  // 三层代谢（D 期 2026-12-06）：observe（只记不注入）→ candidate（以"倾向"软注入）→ strategy（逐字给做法）。
  // 常数来源：yuna78/dsh-plugin-yushe 的成长账（热度衰减 / 命中 2 次才进候选 / 3 天稳定才改判），
  // 以及 minedalang/dsh-dafeiyu-life 的合并门槛（中文 bigram 重叠 ≥0.35 成组、组内 ≥3 条才处理）。
  layers: {
    enabled: true,
    observeTTLDays: 14,        // observe 层只留 14 天，过期进归档（不是硬删）
    observeMax: 2000,          // observe 层自己的上限，不占 strategy 的 maxItems
    promoteFamilyCount: 3,     // 同场景族累计 3 次 → 合成 1 条 candidate（Hippo 式合并）
    familySimilarity: 0.35,    // 同族的 bigram 重叠门槛（与 dsh-dafeiyu-life 同源）
    promoteFamilyKey: 'bigram', // 同族判据：bigram（整句相似，旧口径）| label（处境/应对双键，ADR-0068）
    candidateWidth: 15,        // candidate 注入时不念做法，只念 ≤15 字的"倾向"
    strategyRepeats: 2,        // candidate 被用且结果正 ≥2 次 → 升 strategy
    gcPressureRatio: 0.8,      // 库到 80% 才触发 GC
    gcSqueezeCount: 50,        // 或注入连续挤压 50 次
    gcMinGapMs: 6 * 3600_000,  // 两次 GC 之间至少隔 6 小时（压力触发也不许空转）
    metabolizeGapMs: 30 * 60_000 // promote/gc 的巡检间隔
  }
};

export function resolveExperienceConfig(cfg) {
  const c = cfg?.experience;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  // 自省提示用：null / 空串 / 非数字一律回默认；0 对概率来说是合法的"关闭"，
  // 但对冷却间隔没意义（0 秒冷却 = 每轮都提），所以 gap 不接受 <= 0。
  const numOr = (v, d, { allowZero = true } = {}) => {
    if (v === null || v === undefined || v === '') return d;
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    if (!allowZero && n <= 0) return d;
    return n;
  };
  return {
    enabled: c?.enabled !== false,
    maxItems: num(c?.maxItems, EXPERIENCE_DEFAULTS.maxItems),
    maxCharsPerField: num(c?.maxCharsPerField, EXPERIENCE_DEFAULTS.maxCharsPerField),
    maxEvidenceChars: num(c?.maxEvidenceChars, EXPERIENCE_DEFAULTS.maxEvidenceChars),
    minItemsFloor: num(c?.minItemsFloor, EXPERIENCE_DEFAULTS.minItemsFloor),
    maxItemsHardCap: num(c?.maxItemsHardCap, EXPERIENCE_DEFAULTS.maxItemsHardCap),
    injectTopN: num(c?.injectTopN, EXPERIENCE_DEFAULTS.injectTopN),
    injectMaxChars: num(c?.injectMaxChars, EXPERIENCE_DEFAULTS.injectMaxChars),
    memoryInjectBudgetChars: num(c?.memoryInjectBudgetChars, EXPERIENCE_DEFAULTS.memoryInjectBudgetChars),
    decayPerWake: num(c?.decayPerWake, EXPERIENCE_DEFAULTS.decayPerWake),
    floorWeight: num(c?.floorWeight, EXPERIENCE_DEFAULTS.floorWeight),
    minScore: num(c?.minScore, EXPERIENCE_DEFAULTS.minScore),
    minSim: num(c?.minSim, EXPERIENCE_DEFAULTS.minSim),
    minHits: num(c?.minHits, EXPERIENCE_DEFAULTS.minHits),
    // 零命中兜底（ADR-0023）：默认开，显式 false 才关；门槛夹在 [0.2, 0.9]，
    // 太低等于"每轮硬塞一条"，太高等于没开（admitGate 已经是 0.50）。
    fallbackEnabled: c?.fallbackEnabled !== false,
    fallbackGate: Math.min(0.9, Math.max(0.2, num(c?.fallbackGate, EXPERIENCE_DEFAULTS.fallbackGate))),
    historyMaxEntries: num(c?.historyMaxEntries, EXPERIENCE_DEFAULTS.historyMaxEntries),
    // 自省提示：多久提醒一次她去复盘（概率 + 冷却，双闸门）。设 0 等于关掉。
    selfReflectProbability: numOr(c?.selfReflectProbability, EXPERIENCE_DEFAULTS.selfReflectProbability),
    selfReflectMinGapMs: numOr(c?.selfReflectMinGapMs, EXPERIENCE_DEFAULTS.selfReflectMinGapMs, { allowZero: false }),
    dedupSimilarity: num(c?.dedupSimilarity, EXPERIENCE_DEFAULTS.dedupSimilarity),
    refineSimilarity: num(c?.refineSimilarity, EXPERIENCE_DEFAULTS.refineSimilarity),
    refineOnOverflow: c?.refineOnOverflow !== false,
    // 三层代谢：只认这几个键，其余一律回默认；数值做区间夹取，防止手滑写出"永不 GC"或"每轮 GC"。
    layers: (() => {
      const raw = c?.layers && typeof c.layers === 'object' ? c.layers : {};
      const d = EXPERIENCE_DEFAULTS.layers;
      const int = (v, dv, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dv;
      };
      const f = (v, dv, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dv;
      };
      return {
        enabled: raw.enabled !== false,
        observeTTLDays: int(raw.observeTTLDays, d.observeTTLDays, 1, 365),
        observeMax: int(raw.observeMax, d.observeMax, 50, 20000),
        promoteFamilyCount: int(raw.promoteFamilyCount, d.promoteFamilyCount, 2, 20),
        familySimilarity: f(raw.familySimilarity, d.familySimilarity, 0.1, 0.95),
        // 只认两个值，其余手滑一律回 bigram（旧行为），防止把不认识的键当新口径跑。
        promoteFamilyKey: raw.promoteFamilyKey === 'label' ? 'label' : 'bigram',
        candidateWidth: int(raw.candidateWidth, d.candidateWidth, 6, 60),
        strategyRepeats: int(raw.strategyRepeats, d.strategyRepeats, 1, 20),
        gcPressureRatio: f(raw.gcPressureRatio, d.gcPressureRatio, 0.5, 1),
        gcSqueezeCount: int(raw.gcSqueezeCount, d.gcSqueezeCount, 5, 100000),
        gcMinGapMs: int(raw.gcMinGapMs, d.gcMinGapMs, 60_000, 30 * 86400_000),
        metabolizeGapMs: int(raw.metabolizeGapMs, d.metabolizeGapMs, 60_000, 86400_000)
      };
    })()
  };
}

export function bigrams(text) {
  const raw = String(text || '').toLowerCase();
  const out = new Set();
  // 中文（含日韩汉字）：按字二元，这是中文唯一稳的近似
  const han = raw.replace(/[^\p{Script=Han}]+/gu, ' ');
  for (const seg of han.split(' ')) {
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
    if (seg.length === 1) out.add(seg);
  }
  // 非中文：按**整词**，不再按 2 字符切片（2026-12-12 拒答基准查出来的误召回根因）。
  // 以前 window**s** 与 se**nd** 会凭空撞出 "nd"，十六进制 "0f" 也会撞上 "sent0failed"，
  // 于是「Windows 蓝屏」这种跟库里毫无关系的问法能靠 0.143 的相似度过闸。
  // 整词比对后，只有真的同一个词才算重合。
  for (const m of raw.matchAll(/[a-z0-9][a-z0-9_.:#-]*/g)) {
    if (m[0].length >= 2) out.add(m[0]);
  }
  return out;
}

export function overlapScore(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const g of a) if (b.has(g)) hit++;
  return hit / Math.min(a.size, b.size);
}

/** 命中几个 gram（不是比例）。2026-12-12：单 gram 撞上（"一直"/"失败"）就是误召回的主要来源。 */
export function overlapHits(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const g of a) if (b.has(g)) hit++;
  return hit;
}

/**
 * 召回：按当前消息找最相关的经验。
 * 打分 = 场景相似度 * 0.65 + 权重 * 0.35，低于 minScore 的丢弃。
 */

// ── 价值分（A 准入 + B 按价值淘汰）────────────────────────────
// 社区共识（Anthropic Pokémon 实验 / 赵岩 2026-11）：别写死「只记 X 类」的规则，
// 给目标不给写法——强模型的元认知会被死规则压低。所以这里**不判内容对不对**，
// 只给一条经验打「未来还有没有用」的客观信号分：
//   · 证据落地（evidence 非空，越长越可信）        → 有没有原话撑着
//   · 结论明确（outcome 非 neutral）               → 是教训还是流水账
//   · 被验证过（hitCount + reinforcedCount）        → 反复命中/强化过的更值钱
//   · 新鲜度（lastUsedAt 距今，30 天线性衰减）      → 老到没人用的慢慢淡出
// 分数只用于「容量满时谁先走」，不改内容、不删条目、不新增模型调用。
export const IMPORTANCE_WEIGHTS = {
  evidence: 0.3,
  outcome: 0.2,
  validation: 0.3,
  freshness: 0.2
};
