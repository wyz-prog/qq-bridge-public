#!/usr/bin/env node
/**
 * model-score.mjs —— 模型"好不好用"的综合评分
 *
 * 为什么不能只看成功率：
 *   1. 小样本不公平（跑 5 次 5 次成 = 100%，跑 2000 次 20 次失败 = 99%，后者其实更可信）
 *   2. 成功率看不出"便宜又快"：缓存命中率决定每次上下文的实际成本与首字延迟
 *   3. 成功率看不出"上下文膨胀速度"：每步 cacheMiss 越大，越早触发压缩，质量越容易崩
 *   4. 成功率看不出"输出质量"：每步 output tokens 过低往往是敷衍/被截断
 *   5. 成功率完全不管窗口容量：1M 窗口能避免压缩与保护切换，这本身就是巨大的可用性
 *
 * 所以用五维加权 + 时间衰减 + 贝叶斯平滑。
 *
 * 用法：
 *   node scripts/model-score.mjs                # 表格
 *   node scripts/model-score.mjs --json         # 机读
 *   node scripts/model-score.mjs --value        # 追加「性价比榜」：综合分 ÷ 积分系数
 *   node scripts/model-score.mjs --half-life 24 # 自定义衰减半衰期(小时)
 *   node scripts/model-score.mjs --weights reliability=0.3,cache=0.3,economy=0.2,output=0.1,window=0.1
 *   node scripts/model-score.mjs --apply        # 把推荐顺序写回 config.json 的 dsh.modelChain
 *
 * 性价比口径（2026-11-19 用户定）：「不是要最便宜，而是价格和能力综合看」，
 * 且「不同地方的积分不能放一块比」。
 *   综合分本身已含能力(capability)与窗口(window)两个 0.25 权重；
 *   再除以**同一积分池内**的系数，得到「每 1 分买到多少能力」。
 *   跨池（果办分 / 码道分 / 灵犀智点 / Loomy积分 / Qoder积分）单位与赠送额都不同，
 *   **不做横比**——榜单按池分组，池内排序。每日赠送量单独显示（如 Loomy 5000/号/天），
 *   因为赠送额度内实际花销为 0，直接用系数算会低估它。
 *   系数只用于展示/排序建议，**不改变** --apply 的既有分档逻辑（那一步等用户拍板）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const USAGE = path.join(ROOT, 'state', 'token-usage.jsonl');
const CONFIG = path.join(ROOT, 'config.json');

/* ───────────── 参数 ───────────── */

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const hit = argv.find((a) => a.startsWith(n + '='));
  return hit ? hit.slice(n.length + 1) : d;
};

const HALF_LIFE_H = Number(opt('--half-life', 36));
const MAX_AGE_H = Number(opt('--max-age', 24 * 30));
const MIN_SAMPLES = Number(opt('--min-samples', 20));
const PRIOR_STRENGTH = Number(opt('--prior', 30));
const PRIOR_RETRY = Number(opt('--prior-retry', 0.05));

/**
 * 权重（2026-11-04 按老大口径重排）
 *   「模型方面我更看重处理能力和上下文大小这两方面」
 *   → capability / window 各占 0.25，合计一半；可靠性和缓存降到次要。
 *   原来的排法 reliability 0.35 + cache 0.25 = 60%，等于把「稳不稳」当成「好不好」，
 *   结果把能力强但偶尔限流的模型压下去了，老大说不公平就是这一点。
 */
const DEFAULT_WEIGHTS = {
  capability: 0.25,  // 处理能力（模型规格/代际，人工评级 + 可覆盖）
  window: 0.25,      // 上下文窗口大小
  reliability: 0.2,  // 成功率（平滑后）
  cache: 0.15,       // 缓存命中率 → 省钱与首字延迟
  economy: 0.1,      // 每步 cacheMiss → 上下文膨胀速度
  output: 0.05,      // 每步输出量（只作微调，风格差异不该主导排名）
};

/**
 * 处理能力评级（0-100）。
 * 依据：模型代际 + 家族定位（旗舰/中杯/小杯）。这是**人工静态评级**，
 * 不代表实测，但比「成功率」更接近「能不能干活」。
 * 想改就改这里，或用 --capability 覆盖。
 * 匹配规则：按长度从长到短做前缀/包含匹配，越具体越优先。
 */
const CAPABILITY = {
  'deepseek-v4-pro': 92,
  // 2026-11-19 补：新接入的池（果办/码道/灵犀/qoder/our-free-model/router）之前全是兜底 60，
  // 性价比算出来没有区分度。按既有口径（代际 + 家族定位，旗舰/中杯/小杯）补齐。
  'kimi-k3.1-pro': 90,
  'glm-4.7': 88,
  'qwen3.8': 88,
  'deepseek-v4.1': 86,
  'glm-5.3': 86,
  'kimi-k3': 84,
  'openpangu-2.1-pro': 84,
  'qwen-flash': 84,
  'glm-5.2': 82,
  'openpangu-2.1': 82,
  'minimax-m3.1': 80,
  'qwen3.5': 80,
  'glm-5.3-flash': 78,
  'glm-5.1': 78,
  'deepseek-v4-flash': 78,
  'qwen3-vl': 78,
  'LongCat-2.5': 78,
  'hy3': 76,
  'openpangu-2.0-pro': 76,
  'glm-5': 74,
  'deepseek-v3.2': 72,
  'spark-x2.6': 72,
  'loomy-spark': 80,
  'loomy-glm': 82,
  'hy4': 78,
  'glm-4.5': 70,
  'openpangu': 70,
  'qfmodel': 70,
  'particle-1': 70,
  'LongCat-2.0': 68,
  'openpangu-2.0-flash': 58,
  'Qwen3-8B': 52,
  'glm-4v': 45,
  'qwen3': 60,
};
const CAPABILITY_FALLBACK = 60;

/** @returns {{score:number, rated:boolean}} rated=false 表示走的是兜底分，不能当真实能力看 */
function capabilityOf(id) {
  const key = String(id).toLowerCase();
  const hits = Object.keys(CAPABILITY)
    .map((k) => ({ k, at: key.indexOf(k.toLowerCase()) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => b.k.length - a.k.length);
  return hits.length ? { score: CAPABILITY[hits[0].k], rated: true } : { score: CAPABILITY_FALLBACK, rated: false };
}

let WEIGHTS = { ...DEFAULT_WEIGHTS };
const wOverride = opt('--weights', '');
if (wOverride) {
  WEIGHTS = { ...DEFAULT_WEIGHTS };
  for (const kv of wOverride.split(',')) {
    const [k, v] = kv.split('=').map((s) => s.trim());
    if (k in WEIGHTS && Number.isFinite(Number(v))) WEIGHTS[k] = Number(v);
  }
  const sum = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
  if (sum > 0) for (const k of Object.keys(WEIGHTS)) WEIGHTS[k] /= sum;
}

/**
 * provider 成本档：用于"同分时的取舍"，也单独展示给用户看
 *
 * 2026-11-04 用户定口径（原话）：「有一些是有免费额度但后面收费的，就按收费来」
 * → 「赠送额度 / 限时免费 / 新号赠费」一律算 paid，不算 free。
 *   判据：额度用尽后**会不会真的扣钱**。会扣 → paid；不扣只是限流 → free。
 *
 * 因此 longcat（美团赠送 1000 万，用尽须充值）从 free 改为 paid。
 * 但它是"额度态"，额度没耗尽前不花钱，所以单独给 quota-paid 一档，
 * 排序时仍钉在收费侧，只是排在纯余额付费（bailian）之前。
 */
const PROVIDER_COST = {
  zhipu: { tier: 'free', note: '长期免费模型' },
  siliconflow: { tier: 'free', note: '长期免费模型' },
  longcat: { tier: 'quota', note: '赠送1000万·用尽收费' },
  'longcat-vision': { tier: 'quota', note: '赠送额度·用尽收费' },
  hfapi: { tier: 'free', note: '公益站（个别模型收费）' },
  'hfapi-vision': { tier: 'free', note: '公益站' },
  bailian: { tier: 'paid', note: '新号赠额→按 token 扣费' },
  'bailian-vision': { tier: 'paid', note: '赠额→扣费' },
  'deepseek-account': { tier: 'paid', note: '本人账号余额' },
  modelscope: { tier: 'free', note: '魔搭免费推理API·国内直连' },
  // 2026-11-19 补：新接入的池此前是 unknown（被当最贵排在链尾），按真实计费方式归级。
  officeace: { tier: 'paid', note: '果办积分·按系数' },
  'officeace-vision': { tier: 'paid', note: '果办积分·按系数' },
  codearts: { tier: 'paid', note: '码道积分·按次/套餐' },
  'codearts-vision': { tier: 'paid', note: '码道积分' },
  'wps-lingxi': { tier: 'paid', note: '灵犀智点·按倍率' },
  qoder: { tier: 'paid', note: 'Qoder 订阅额度' },
  router: { tier: 'paid', note: 'Loomy 积分' },
  'our-free-model': { tier: 'free', note: '免费聚合网关' },
};

/** 按 ¥/token 计价的厂商：没有积分系数，不能与「系数」混算性价比 */
const YEN_PRICED_PROVIDERS = new Set(['bailian', 'deepseek-account']);

/**
 * 模型级成本覆盖：provider 内部不同模型计费方式不同的，逐条钉死。
 * key 用 `provider/model`，避免同名模型在不同站价格混淆。
 */
const MODEL_COST = {
  // hfapi 的免费档里混着按 ¥ 计价的：不单列出来就会被当白嫖，性价比榜会把它顶到第一。
  'hfapi/deepseek-v4-pro': { tier: 'paid', note: '¥1/¥4 每百万' },
  'hfapi/glm-5.3-flash': { tier: 'paid', note: '¥0.06/M' },
  'hfapi/deepseek-v4.1-flash': { tier: 'paid', note: '¥0.045/M' },
  'bailian/qwen-flash': { tier: 'paid', note: '赠额→阶梯扣费' },
  'bailian/deepseek-v4-pro': { tier: 'paid', note: '赠额→扣费' },
  'bailian/deepseek-v4.1-flash': { tier: 'paid', note: '赠额→扣费' },
};

/** free=0 长期白嫖 / quota=1 额度态（用尽即收费）/ paid=2 直接扣钱 */
const COST_RANK = { free: 0, quota: 1, paid: 2 };

/* ───────────── 积分系数（性价比榜用） ─────────────
 *
 * 量纲统一为「1 = 基准价」：果办/码道的系数、灵犀的倍率、qoder 的 priceFactor、
 * router 的积分倍率都按同一个意思理解，免费档记 0。
 *
 * 取值顺序：state/model-coefficients.json（覆盖） → 精确 provider/model → 同名模型 → 整家默认。
 * 取不到就记 null（未知），**不猜**——宁可这一档不进性价比榜，也不拿假数字误导排序。
 *
 * 时效纪律：下面是基线值，改价/改倍率后请写 state/model-coefficients.json 覆盖，
 * 不要把「当前价」当成常量理解；重复值只为离线可用。
 */
const COEFFICIENT_EXACT = {
  'officeace/openpangu-2.1-pro': 0.07,
  'officeace/glm-5.3-flash': 0.08,
  'officeace/deepseek-v4.1-flash': 0.18,
  'codearts/deepseek-v4.1-flash': 0.18,
  'wps-lingxi/deepseek-v4.1-flash': 0.12,
  'qoder/qfmodel': 0.10,
  'router/loomy-glm': 0.8,
  // spark-x2.6 早期记 0 积分；2026-11-17 起客户端已标 x2.5 倍率，按收费档理解。
  'router/loomy-spark': 2.5,
};
/** 果办/码道共用同一套模型名与系数口径（refresh-model-combos.mjs 同规）。 */
const COEFFICIENT_BY_MODEL = {
  'openpangu-2.1-pro': 0.07,
  'glm-5.3-flash': 0.08,
  'deepseek-v4.1-flash': 0.18,
  'deepseek-v4.1-flash-1017': 0.18,
  'glm-5.3': 0.79,
  'glm-5.2': 0.7,
  'glm-5.1': 0.67,
  'glm-5': 0.5,
  'deepseek-v3.2': 0.3,
  'deepseek-v4-flash-0731': 0.27,
  'kimi-k3': 2.38,
  'kimi-k3.1-pro-highspeed': 3.25,
};
const COEFFICIENT_BY_PROVIDER = {
  zhipu: 0,
  modelscope: 0,
  hfapi: 0,
  siliconflow: 0,
  'our-free-model': 0,
};

const COEFF_FILE = (() => {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'model-coefficients.json'), 'utf8'));
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
})();
const COEFFICIENT_OVERRIDE = COEFF_FILE.models && typeof COEFF_FILE.models === 'object' ? COEFF_FILE.models : {};
const POOL_OVERRIDE = COEFF_FILE.pools && typeof COEFF_FILE.pools === 'object' ? COEFF_FILE.pools : {};

/**
 * 积分池元数据。**关键：每个池的单位与赠送额不同，池间不可横比。**
 *   unit       该池自己的计价单位（分 / 智点 / 积分 / ¥）
 *   dailyGrant 每日赠送量；赠送额度内实际花销为 0，单看系数会低估这家
 * 时效：这些值会变，改价/改赠送后写 state/model-coefficients.json 的 pools 覆盖。
 */
const POOL_META = {
  officeace: { label: '果办', unit: '分' },
  codearts: { label: '码道', unit: '分' },
  'wps-lingxi': { label: '灵犀', unit: '智点' },
  qoder: { label: 'Qoder', unit: '积分' },
  // 2026-11-18 config 记录：Loomy 两个号每天各赠 5000 积分，先用赠送额度再算花销。
  router: { label: 'Loomy', unit: '积分', dailyGrant: 5000 },
  zhipu: { label: '智谱', unit: '免费额度' },
  modelscope: { label: '魔搭', unit: '免费额度' },
  hfapi: { label: 'HF公益站', unit: '免费额度 / ¥' },
  siliconflow: { label: '硅基', unit: '免费额度' },
  bailian: { label: '百炼', unit: '¥' },
  'deepseek-account': { label: '本人账号', unit: '¥' },
};

function poolOf(provider) {
  const base = String(provider).replace(/-vision$/, '');
  return { base, ...(POOL_META[base] ?? { label: base, unit: '—' }), ...(POOL_OVERRIDE[base] ?? {}) };
}

/** @returns {{coef: number|null, from: 'override'|'exact'|'model'|'provider'|'unknown'}} */
function coefficientOf(provider, model) {
  const pid = `${provider}/${model}`;
  if (Number.isFinite(Number(COEFFICIENT_OVERRIDE[pid]))) {
    return { coef: Number(COEFFICIENT_OVERRIDE[pid]), from: 'override' };
  }
  if (Number.isFinite(Number(COEFFICIENT_EXACT[pid]))) return { coef: COEFFICIENT_EXACT[pid], from: 'exact' };
  const base = String(provider).replace(/-vision$/, '');
  if (Number.isFinite(Number(COEFFICIENT_BY_MODEL[model]))) return { coef: COEFFICIENT_BY_MODEL[model], from: 'model' };
  // vision 孪生与本体同价
  if (Number.isFinite(Number(COEFFICIENT_EXACT[`${base}/${model}`]))) {
    return { coef: COEFFICIENT_EXACT[`${base}/${model}`], from: 'exact' };
  }
  if (Number.isFinite(Number(COEFFICIENT_BY_PROVIDER[base]))) {
    return { coef: COEFFICIENT_BY_PROVIDER[base], from: 'provider' };
  }
  return { coef: null, from: 'unknown' };
}

/**
 * 哪些模型算"链候选"：
 *   - 排除 *-vision：图片识别专用 provider，不参与纯文本对话
 *   - 排除 deepseek-account：本人账号余额，成本敏感，不由自动链调度
 *   - 必须出现在 dsh.modelWindows 里（否则不知道窗口，无法做窗口感知降级）
 */
const isChainCandidate = (id, provider, win) =>
  !String(provider).endsWith('-vision') &&
  provider !== 'deepseek-account' &&
  win > 0;

/* ───────────── 采集 ───────────── */

function loadWindows() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    return cfg?.dsh?.modelWindows || {};
  } catch {
    return {};
  }
}
const WINDOWS = loadWindows();

const now = Date.now();
const acc = new Map();

function bucket(id) {
  let b = acc.get(id);
  if (!b) {
    b = {
      id,
      provider: id.split('/')[0],
      model: id.split('/').slice(1).join('/'),
      wTurns: 0, wRetry: 0, nTurns: 0,
      wHit: 0, wMiss: 0,
      wOut: 0, wReason: 0, wSteps: 0,
      sessions: new Set(),
      lastSeen: 0,
      firstSeen: Infinity,
    };
    acc.set(id, b);
  }
  return b;
}

if (fs.existsSync(USAGE)) {
  const lines = fs.readFileSync(USAGE, 'utf8').split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.k !== 'turn') continue;
    if (!o.provider || !o.model) continue;
    const ageH = (now - o.t) / 3_600_000;
    if (ageH < 0 || ageH > MAX_AGE_H) continue;
    // 指数时间衰减：越近的观测权重越高
    const w = Math.pow(0.5, ageH / HALF_LIFE_H);
    if (w < 1e-4) continue;

    const b = bucket(`${o.provider}/${o.model}`);
    const retry = Number(o.retry) || 0;
    b.wTurns += w;
    b.nTurns += 1;
    if (retry > 0) b.wRetry += w;
    b.wSteps += w;
    b.wHit += w * (o.b?.cacheHit || 0);
    b.wMiss += w * (o.b?.cacheMiss || 0);
    b.wOut += w * (o.b?.output || 0);
    b.wReason += w * (o.b?.reasoning || 0);
    if (o.sid) b.sessions.add(o.sid);
    if (o.t > b.lastSeen) b.lastSeen = o.t;
    if (o.t < b.firstSeen) b.firstSeen = o.t;
  }
}

/* ───────────── 归一化工具 ───────────── */

const clamp01 = (x) => Math.max(0, Math.min(1, x));
/** 对数区间归一化：val 越小分越高 */
function invLogScore(val, best, worst) {
  if (!Number.isFinite(val) || val <= 0) return 100;
  const lo = Math.log(Math.max(1, best));
  const hi = Math.log(Math.max(best * 1.01, worst));
  if (hi - lo < 1e-9) return 100;
  return 100 * clamp01(1 - (Math.log(val) - lo) / (hi - lo));
}
/** 对数区间归一化：val 越大分越高 */
function logScore(val, worst, best) {
  if (!Number.isFinite(val) || val <= 0) return 0;
  const lo = Math.log(Math.max(1, worst));
  const hi = Math.log(Math.max(worst * 1.01, best));
  if (hi - lo < 1e-9) return 100;
  return 100 * clamp01((Math.log(val) - lo) / (hi - lo));
}

/* ───────────── 逐模型计算 ───────────── */

const rows = [];
for (const b of acc.values()) {
  if (b.wTurns < 0.5) continue;

  // 1) 可靠性：贝叶斯平滑后的重试率。样本少 → 向先验收缩
  const smoothedRetry = (b.wRetry + PRIOR_STRENGTH * PRIOR_RETRY) / (b.wTurns + PRIOR_STRENGTH);
  const reliability = 100 * clamp01(1 - smoothedRetry / 0.5); // 重试率 50% 记 0 分

  // 2) 缓存效率
  const cacheDenom = b.wHit + b.wMiss;
  const cacheRate = cacheDenom > 0 ? b.wHit / cacheDenom : 0;
  const cache = 100 * clamp01(cacheRate);

  // 3) 上下文经济性（每步 cacheMiss 越少越好）
  const missPerStep = b.wSteps > 0 ? b.wMiss / b.wSteps : 0;
  // 4) 输出充实度
  const outPerStep = b.wSteps > 0 ? b.wOut / b.wSteps : 0;

  const win = Number(WINDOWS[b.id]) || 0;
  const cost = MODEL_COST[`${b.provider}/${b.model}`] || PROVIDER_COST[b.provider] || { tier: 'unknown', note: '未知' };
  // ¥ 计价厂商（hfapi 付费模型 / 百炼 / 本人账号）与「积分系数」不是一个量纲：
  // 其免费档记 0，付费档一律 null（不进性价比榜），不拿同名积分系数硬套。
  const co = coefficientOf(b.provider, b.model);
  const baseProvider = String(b.provider).replace(/-vision$/, '');
  const coef = YEN_PRICED_PROVIDERS.has(baseProvider)
    ? (cost.tier === 'free' ? 0 : null)
    : co.coef;
  const cap = capabilityOf(b.id);

  rows.push({
    id: b.id,
    provider: b.provider,
    model: b.model,
    turns: b.nTurns,
    weightedTurns: +b.wTurns.toFixed(1),
    retryRate: b.wTurns > 0 ? b.wRetry / b.wTurns : 0,
    smoothedRetry,
    cacheRate,
    missPerStep,
    outPerStep,
    window: win,
    sessions: b.sessions.size,
    lastSeen: b.lastSeen,
    cost,
    capability: cap.score,
    capabilityRated: cap.rated,
    coefficient: coef,
    coefficientFrom: co.from,
    pool: baseProvider,
    poolLabel: poolOf(b.provider).label,
    unit: poolOf(b.provider).unit,
    dailyGrant: poolOf(b.provider).dailyGrant ?? null,
    reliability,
    cache,
  });
}

// 跨模型归一化 missPerStep / outPerStep
const misses = rows.map((r) => r.missPerStep).filter((v) => v > 0).sort((a, b) => a - b);
const outs = rows.map((r) => r.outPerStep).filter((v) => v > 0).sort((a, b) => a - b);
const missBest = misses.length ? misses[Math.floor(misses.length * 0.05)] : 5_000;
const missWorst = misses.length ? misses[misses.length - 1] : 80_000;
const outWorst = outs.length ? outs[0] : 50;
const outBest = outs.length ? outs[outs.length - 1] : 900;

const WIN_FLOOR = 65_000;
const WIN_CEIL = 1_000_000;

for (const r of rows) {
  r.economy = invLogScore(r.missPerStep, missBest, missWorst);
  r.output = logScore(r.outPerStep, outWorst, outBest);
  r.windowScore = r.window > 0
    ? 100 * clamp01((Math.log(r.window) - Math.log(WIN_FLOOR)) / (Math.log(WIN_CEIL) - Math.log(WIN_FLOOR)))
    : 0;

  // 小样本惩罚：样本不足时向 60 分收缩，避免"跑 3 次全成 = 满分"
  const conf = clamp01(r.weightedTurns / MIN_SAMPLES);
  const shrink = (v) => v * conf + 60 * (1 - conf);

  let score =
    WEIGHTS.capability * r.capability +
    WEIGHTS.window * r.windowScore +
    WEIGHTS.reliability * shrink(r.reliability) +
    WEIGHTS.cache * shrink(r.cache) +
    WEIGHTS.economy * shrink(r.economy) +
    WEIGHTS.output * shrink(r.output);

  r.confidence = conf;
  r.score = score;
  r.candidate = isChainCandidate(r.id, r.provider, r.window);
  // 性价比 = 综合分 ÷ 积分系数（分数里已含能力 0.25 + 窗口 0.25）。
  // 免费档不除零：单列 free，排序时按综合分排在最前（白嫖本身就是最高性价比）。
  r.free = r.coefficient === 0;
  r.value = r.coefficient !== null && r.coefficient > 0 ? +(score / r.coefficient).toFixed(1) : null;
}

// 排序：综合分降序；同分（±1.5）时免费优先、再按缓存命中率
rows.sort((a, b) => {
  if (a.candidate !== b.candidate) return a.candidate ? -1 : 1;
  if (Math.abs(a.score - b.score) > 1.5) return b.score - a.score;
  const ca = COST_RANK[a.cost.tier] ?? 9;
  const cb = COST_RANK[b.cost.tier] ?? 9;
  if (ca !== cb) return ca - cb;
  return b.cacheRate - a.cacheRate;
});

/* ───────────── 推荐链路 ───────────── */

/* ───────────── 实时额度感知（--probe-aware） ───────────── */

/**
 * 历史评分回答的是「这个模型过去好不好用」，回答不了「它现在还能不能用」。
 * 2026-11-04 实测：按分数排完，链头是 hfapi/hy3（66 分、免费），但 hfapi 整站
 * 额度已耗尽（探针 quota），而且 hfapi 在 protectedProviders 里不隔离 →
 * 每回合都先撞一次墙再降级，白白多一次失败和几秒延迟。
 *
 * 所以 --apply 默认带探针感知：**同一成本组内部**，探针 ok 的排前面，
 * 限流的其次，额度耗尽的垫底。不跨组 —— 「免费优先」的大原则不被额度打破。
 * 探针数据超过 6 小时视为过期，退回纯历史评分。
 */
const PROBE_TTL_MS = 6 * 3600 * 1000;

function loadProbes() {
  const f = path.join(ROOT, 'state', 'quota-monitor.json');
  try {
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!m.lastRunAt || Date.now() - m.lastRunAt > PROBE_TTL_MS) return null;
    return m.tiers || {};
  } catch {
    return null;
  }
}

const PROBES = flag('--probe-aware') || flag('--apply') ? loadProbes() : null;

/** 0=现在可用 1=没探过 2=限流（可能自愈） 3=额度耗尽（短期没救） */
function probeRank(id) {
  if (!PROBES) return 0;
  const p = PROBES[id];
  if (!p) return 1;
  if (p.kind === 'ok' || p.kind === 'pool') return 0; // pool = 日额度超额但累计池兜底，仍可用
  if (p.kind === 'throttle') return 2;
  return 3;
}

/**
 * provider 硬限流（rpm）。数据来源是官方 /v1/usage 的 `limits.rpm_limit`，不是猜的。
 * 2026-11-04：hfapi 返回 rpm_limit=8 / max_concurrency=2，而一次多会话唤醒
 * （群 + 私聊 + 黑话学习）能同时打 4~6 个请求 → 必然 429，日志里已经复现。
 * 这种源再省钱也不该占链头，它在组内后置：不是降级，是别让它当第一道墙。
 * 没标注的 provider 表示「未知」，按不限处理——不能因为不知道就惩罚。
 */
const PROVIDER_RPM = {};

/** 0=限流不吃紧 1=每分钟请求太少，不适合当链头 */
function rpmRank(provider) {
  const rpm = PROVIDER_RPM[provider];
  return rpm && rpm < 20 ? 1 : 0;
}

/**
 * 链路的排法不是"纯按分数"，而是带策略：
 *   1. 只在候选池内排（排除 vision / 本人账号 / 未配窗口）
 *   2. 长期免费（zhipu / siliconflow / hfapi 免费模型）按综合分降序 —— 日常主力
 *   3. 赠送额度态（longcat，用尽即收费）整组排在免费之后 —— 额度也是钱，只是还没扣
 *   4. 直接扣钱（bailian / hfapi 计价模型）无条件钉在链尾 —— 隐藏能源
 *   5. 组内先看探针（能不能用），再看综合分；样本不足的降一档
 *
 * 2026-11-04 用户口径：凡是"免费额度用完后要收费"的，一律按收费归级。
 */
function recommendChain() {
  const cands = rows.filter((r) => r.candidate);
  const tierOf = (r) => COST_RANK[r.cost.tier] ?? 3;
  const confident = cands.filter((r) => r.confidence >= 0.5 && tierOf(r) === 0);
  const unsure = cands.filter((r) => r.confidence < 0.5 && tierOf(r) === 0);
  const quota = cands.filter((r) => tierOf(r) === 1);
  const paid = cands.filter((r) => tierOf(r) >= 2);
  // 组内：先探针健康度 → 再限流风险 → 最后综合分
  const byScore = (a, b) =>
    probeRank(a.id) - probeRank(b.id) ||
    rpmRank(a.provider) - rpmRank(b.provider) ||
    b.score - a.score;
  // 免费组跨 confident/unsure 也要合起来按探针排，否则"没探过的样本不足模型"
  // 会因为分在 unsure 桶里而被塞到已探明不可用的模型后面
  const free = [...confident, ...unsure].sort(byScore);
  return [...free, ...quota.sort(byScore), ...paid.sort(byScore)];
}

/* ───────────── 输出 ───────────── */

const pad = (s, n, right) => {
  const str = String(s);
  const w = [...str].length;
  return right ? ' '.repeat(Math.max(0, n - w)) + str : str + ' '.repeat(Math.max(0, n - w));
};
const pct = (v) => (v * 100).toFixed(1) + '%';
const kfmt = (v) => (v >= 1000 ? (v / 1000).toFixed(1) + 'K' : String(Math.round(v)));
const ago = (t) => {
  if (!t) return '—';
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  return Math.floor(h / 24) + ' 天前';
};

if (flag('--json')) {
  console.log(JSON.stringify({
    weights: WEIGHTS,
    halfLifeHours: HALF_LIFE_H,
    generatedAt: new Date(now).toISOString(),
    models: rows,
    recommendedChain: recommendChain().map((r) => r.id),
    // 按积分池分组：池间单位不同，不提供跨池总榜。
    valueRankingByPool: Object.fromEntries(
      [...new Set(rows.filter((r) => r.candidate).map((r) => r.pool))].map((pool) => {
        const list = rows.filter((r) => r.candidate && r.pool === pool);
        const meta = poolOf(pool);
        const rank = (r) => (r.coefficient === null ? 2 : r.free ? 0 : 1);
        return [pool, {
          label: meta.label,
          unit: meta.unit,
          dailyGrant: meta.dailyGrant ?? null,
          models: list
            .sort((a, b) => rank(a) - rank(b) || (a.free ? b.score - a.score : b.value - a.value))
            .map((r) => ({
              id: r.id,
              score: +r.score.toFixed(1),
              capability: r.capability,
              capabilityRated: r.capabilityRated,
              coefficient: r.coefficient,
              value: r.value,
              free: r.free,
            })),
        }];
      })
    ),
  }, null, 2));
} else {
  const line = (r, i) => {
    const mark = r.confidence < 0.5 ? '~' : ' ';
    return (
      pad(mark + (i + 1), 3) + pad(r.id, 34) + pad(r.score.toFixed(1), 7) +
      pad(r.capabilityRated ? r.capability.toFixed(0) : r.capability.toFixed(0) + '?', 7) + pad(r.windowScore.toFixed(0), 7) +
      pad(r.reliability.toFixed(0), 7) + pad(r.cache.toFixed(0), 7) +
      pad(r.economy.toFixed(0), 7) + pad(r.output.toFixed(0), 7) +
      pad(r.turns, 6) + pad(pct(r.retryRate), 7) +
      pad(kfmt(r.missPerStep), 9) + pad(kfmt(r.outPerStep), 8) +
      pad(r.cost.tier === 'free' ? '免费' : r.cost.tier === 'quota' ? '额度' : r.cost.tier === 'paid' ? '付费' : '?', 6) +
      ago(r.lastSeen)
    );
  };
  const HEAD =
    pad('#', 3) + pad('provider/model', 34) + pad('综合', 7) +
    pad('能力', 7) + pad('窗口', 7) + pad('可靠', 7) + pad('缓存', 7) +
    pad('膨胀', 7) + pad('输出', 7) +
    pad('回合', 6) + pad('重试', 7) + pad('miss/步', 9) + pad('out/步', 8) + pad('成本', 6) + '最近';
  const SEP = '─'.repeat(156);

  console.log('');
  console.log('══ 模型综合评分（不是只看成功率）═══════════════════════════════════');
  console.log(`   衰减半衰期 ${HALF_LIFE_H}h · 样本 <${MIN_SAMPLES} 向 60 分收缩 · 权重 ${Object.entries(WEIGHTS).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' ')}`);
  console.log('');
  console.log('【可入链候选】（非 vision、非本人账号、已配窗口）');
  console.log(HEAD);
  console.log(SEP);
  const cands = rows.filter((r) => r.candidate);
  cands.forEach((r, i) => console.log(line(r, i)));

  const others = rows.filter((r) => !r.candidate);
  if (others.length) {
    console.log('');
    console.log('【仅观测·不入链】（vision 专用 / 本人付费账号 / 未配窗口）');
    console.log(HEAD);
    console.log(SEP);
    others.forEach((r, i) => console.log(line(r, i)));
  }
  console.log(SEP);
  console.log('   ~ = 样本不足（已向中位收缩，结论仅供参考）');
  console.log('   可靠=成功率(平滑)  缓存=命中率  膨胀=每步新token(越高越差)  输出=每步产出  窗口=容量');
  console.log('');

  const poor = cands.filter((r) => r.confidence >= 0.5 && r.smoothedRetry > 0.2);
  if (poor.length) {
    console.log('⚠ 重试率偏高（>20%，建议排到链尾或降权）：');
    for (const r of poor) console.log(`   · ${r.id}  重试 ${pct(r.retryRate)}  缓存命中仅 ${pct(r.cacheRate)}  膨胀 ${kfmt(r.missPerStep)}/步`);
    console.log('');
  }

  const chain = recommendChain();
  console.log('建议链路（策略排序，不是纯按分数）:');
  chain.forEach((r, i) => {
    const tag = r.cost.tier === 'paid' ? '  ← 链尾兜底（隐藏能源，只在前面全挂时动用）' : '';
    console.log(`   [${i}] ${r.id}  ${r.score.toFixed(1)} 分  ${kfmt(r.window)} 窗口  ${r.cost.note}${tag}`);
  });
  console.log('');

  if (flag('--value')) {
    const cands = rows.filter((r) => r.candidate);
    const groups = new Map();
    for (const r of cands) {
      if (!groups.has(r.pool)) groups.set(r.pool, []);
      groups.get(r.pool).push(r);
    }
    const order = [...groups.keys()].sort((a, b) => poolOf(a).label.localeCompare(poolOf(b).label, 'zh'));
    console.log('══ 性价比（按积分池分组；池间单位与赠送额不同，不做横比）══');
    console.log('   池内：免费 → 性价比高 → 系数未知垫底；分组先后不代表优劣。');
    console.log('   性价比 = 综合分 ÷ 池内系数，分数已含能力 0.25 + 窗口 0.25。');
    const VHEAD =
      pad('#', 3) + pad('provider/model', 34) + pad('综合', 7) + pad('能力', 7) +
      pad('窗口', 7) + pad('系数', 7) + pad('池内性价比', 11) + '样本';
    for (const pool of order) {
      const meta = poolOf(pool);
      const list = groups.get(pool);
      const known = list.filter((r) => r.coefficient !== null);
      const free = known.filter((r) => r.free).sort((a, b) => b.score - a.score);
      const paid = known.filter((r) => !r.free).sort((a, b) => b.value - a.value);
      const unknown = list.filter((r) => r.coefficient === null);
      const grant = meta.dailyGrant ? ` · 每日赠送 ${meta.dailyGrant}/号（赠送额度内实际 0 花销）` : '';
      console.log('');
      console.log(`[${meta.label}] 单位=${meta.unit}${grant}`);
      console.log(VHEAD);
      console.log('─'.repeat(94));
      [...free, ...paid, ...unknown].forEach((r, i) => {
        const capCell = r.capabilityRated ? r.capability.toFixed(0) : r.capability.toFixed(0) + '?';
        const coefCell = r.coefficient === null ? '未知' : r.free ? '免费' : r.coefficient.toFixed(2);
        const valueCell = r.coefficient === null ? '—' : r.free ? '∞' : Math.round(r.value).toString();
        console.log(
          pad(i + 1, 3) + pad(r.id, 34) + pad(r.score.toFixed(1), 7) + pad(capCell, 7) +
          pad(r.window ? kfmt(r.window) : '—', 7) + pad(coefCell, 7) + pad(valueCell, 11) + r.turns
        );
      });
    }
    console.log('');
    console.log('   注：分数低但窗口大/免费的档，价值在「装得下、不花钱」，不体现在分数上是正常的。');
    console.log('   能力带 ? = 走兜底 60 分，池内排序可信度低，建议先在 CAPABILITY 里定档。');
    console.log('');
  }
}

/* ───────────── --apply ───────────── */

if (flag('--apply')) {
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const oldChain = cfg?.dsh?.modelChain || [];
  const oldSig = oldChain.map((t) => `${t.provider}/${t.model}`).join('>');

  const target = recommendChain();
  const newChain = target.map((r) => {
    const prev = oldChain.find((t) => `${t.provider}/${t.model}` === r.id) || {};
    return { ...prev, provider: r.provider, model: r.model };
  });
  const newSig = newChain.map((t) => `${t.provider}/${t.model}`).join('>');

  if (oldSig === newSig) {
    console.log('链顺序未变，无需写入。');
  } else {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
    const bak = `${CONFIG}.bak-score-${stamp}`;
    fs.copyFileSync(CONFIG, bak);
    cfg.dsh.modelChain = newChain;
    fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log(`✓ 已写入 config.json（备份 ${path.basename(bak)}）`);
    console.log(`  旧: ${oldSig}`);
    console.log(`  新: ${newSig}`);
    console.log('  ⚠ 需重启桥接使其生效（链指纹变化会自动作废旧光标）。');
  }
}
