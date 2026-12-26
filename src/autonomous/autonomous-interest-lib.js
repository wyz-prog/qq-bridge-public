// T3 经历→兴趣 δ：把自主 EXECUTE 变成可回溯的经历账（episodic.jsonl）。
// 铁律：
//   1. δ 只来自注入的真实权重源；无源返回空对象，绝不编造。
//   2. 每条 δ 关联 ep-<hash8> 来源 episode（listDeltas 扁平化时带 episodeId）。
//   3. 经历账独立于 audit.jsonl，写经历绝不碰审计链（分层契约）。
//   4. 只追加、坏源过滤、无经历留空——任何"为了好看"的生成都禁止。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveValidityConfig } from '../memory/memory-validity-lib.js';

const DEFAULT_EPISODIC = 'state/autonomous/episodic.jsonl';
const MAX_DELTA = 0.5; // 单次经历 δ 绝对值上限，超过视为脏数据过滤

/**
 * 兴趣种子池的"新鲜度"（2026-12-08）：派生结果不能永远当现状。
 * `interest-seeds.json` 是 `derive-interest-seeds.mjs` 从最近 7 篇日记 + 自述算出来的，
 * 半个月不重算，里面的 hits 反映的就是半个月前的她——拿它挑"现在最感兴趣的主题"
 * 等于拿旧结论当现状。没有 `_derivedAt` 的旧文件不判过期（无法证明），只标记。
 *
 * @param {string|object} fileOrObj 文件路径或已解析对象
 * @returns {{enabled:boolean, stale:boolean, derivedAt:number, ageDays:number|null, maxAgeDays?:number, reason:string}}
 */
export function interestSeedsStatus(fileOrObj, cfg = {}, at = Date.now()) {
  const vc = resolveValidityConfig(cfg);
  if (!vc.enabled) return { enabled: false, stale: false, derivedAt: 0, ageDays: null, reason: 'validity-off' };
  let obj = fileOrObj;
  if (typeof fileOrObj === 'string') {
    try { obj = JSON.parse(fs.readFileSync(fileOrObj, 'utf8')); } catch {
      return { enabled: true, stale: false, derivedAt: 0, ageDays: null, reason: 'no-file' };
    }
  }
  const derivedAt = Number(obj?._derivedAt) || 0;
  if (!derivedAt) return { enabled: true, stale: false, derivedAt: 0, ageDays: null, reason: 'no-derived-at' };
  const ageDays = Math.max(0, (at - derivedAt) / 86400000);
  const stale = ageDays > vc.interestSeedsMaxAgeDays;
  return {
    enabled: true,
    stale,
    derivedAt,
    ageDays: Math.round(ageDays * 10) / 10,
    maxAgeDays: vc.interestSeedsMaxAgeDays,
    reason: stale ? 'stale' : 'fresh'
  };
}

// 默认权重源：空实现。设计文档 §1.3「无则留空，禁止编造假解释」——无源一律空。
function emptyWeightSource() {
  return {};
}

// 真实权重源：从 interest-seeds.json 的真实日记命中次数（_ranking.hits）算 δ。
// 铁律：hits 是现成真实数据，本工厂只读取 + 归一化，不生成、不估算、不编造主题。
// δ = hits / totalHits（四舍五入 4 位）；cleanDelta 会过滤 > MAX_DELTA / 为 0 的项。
// 无文件 / 坏数据 / 无 hits → 空对象，绝不现场编主题。
function createHitsWeightSource(root, node = {}, cfg = {}) {
  const file = typeof node.seedsFile === 'string' && node.seedsFile.trim()
    ? node.seedsFile
    : DEFAULT_SEEDS_FILE;
  const abs = path.isAbsolute(file) ? file : path.join(root || '', file);
  return (ep) => {
    // 只强化本次经历实际选中的主题（ep.theme），不再给全部主题按比例记 δ。
    // 否则所有主题同比例上涨，累积权重永远保持 hits 排序，行为不会变化。
    const theme = typeof ep?.theme === 'string'
      ? ep.theme.trim()
      : (typeof ep?.theme?.text === 'string' ? ep.theme.text.trim() : '');
    if (!theme) return {}; // 无本次主题 → 不强化，绝不编造
    let j;
    try { j = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { return {}; }
    // 派生结果过期 → 不再拿旧 hits 算 δ（否则旧"兴趣"会一直自我强化）。
    if (interestSeedsStatus(j, cfg, Date.now()).stale) return {};
    const rank = Array.isArray(j?._ranking) ? j._ranking : [];
    let total = 0;
    const found = [];
    for (const r of rank) {
      const hits = Number(r?.hits);
      if (!r || typeof r.seed !== 'string' || !r.seed.trim()) continue;
      if (!Number.isFinite(hits) || hits <= 0) continue;
      total += hits;
      if (r.seed.trim() === theme) found.push({ seed: r.seed.trim(), hits });
    }
    if (!total || !found.length) return {};
    const out = {};
    for (const r of found) {
      const d = Math.round((r.hits / total) * 10000) / 10000;
      if (d > 0 && d <= MAX_DELTA) out[r.seed] = d;
    }
    return out;
  };
}

// 注册表：config 用字符串名选源（JSON 不能放函数）。未知名 → 空实现，不编造。
const WEIGHT_SOURCES = Object.freeze({ 'hits-normalized': createHitsWeightSource });

export function resolveInterestConfig(cfg = {}, root = null) {
  const node = cfg?.autonomous?.interest ?? {};
  // 优先级：测试/门禁顶层直注函数 > interest.weightSource 函数 > 字符串名注册表 > 空实现。
  let weightSource;
  if (typeof cfg?.weightSource === 'function') {
    weightSource = cfg.weightSource;
  } else if (typeof node.weightSource === 'function') {
    weightSource = node.weightSource;
  } else if (typeof node.weightSource === 'string' && WEIGHT_SOURCES[node.weightSource]) {
    weightSource = WEIGHT_SOURCES[node.weightSource](root, node, cfg);
  } else {
    weightSource = emptyWeightSource;
  }
  return {
    enabled: node.enabled === true, // 默认关，与总闸一致
    weightSource,
    weightDriven: node.weightDriven === true, // 默认关：权重→行为的开关，显式打开才生效
    episodicFile: node.episodicFile || DEFAULT_EPISODIC
  };
}

// 确定性 id：同一次经历（时间+动作+目标+原因+结果）永远同 id，幂等不重复记账。
export function episodeId({ at, intent = {}, outcome = '' } = {}) {
  const seed = JSON.stringify({
    at, action: intent.action ?? '', target: intent.target ?? '',
    reason: intent.reason ?? '', outcome
  });
  return 'ep-' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8);
}

// 清洗权重源返回值：只接受有限数字、非零、|δ|<=MAX_DELTA；其余一律过滤。
function cleanDelta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v === 0 || Math.abs(v) > MAX_DELTA) continue;
    out[k] = v;
  }
  return out;
}

// 从真实经历构造 episode。weightSource 只在执行成功时调用——无经历不留 δ。
export function buildEpisode({
  intent = {}, execution = {}, at = Date.now(), weightSource = null, kind = 'autonomous', theme = null, arc = null
} = {}) {
  const outcome = execution.outcome ?? 'unknown';
  const themeText = typeof theme === 'string'
    ? theme.trim()
    : (typeof theme?.text === 'string' ? theme.text.trim() : '');
  const ep = {
    id: episodeId({ at, intent, outcome }),
    ts: new Date(at).toISOString(),
    kind,
    action: intent.action ?? '',
    target: intent.target ?? '',
    decision_reason: String(intent.reason ?? ''),
    outcome,
    theme: themeText, // 本次经历实际选中的真实主题，供 δ 归因与回源
    arc: arc ? String(arc) : null, // 2026-12-08 生活弧线：挂到哪条持续线上（无弧为 null，不编造）
    context_snapshot_key: 'ctx-' + crypto.createHash('sha256')
      .update(JSON.stringify({ at, target: intent.target ?? '' })).digest('hex').slice(0, 8),
    interest_delta: {},
    consolidated: false
  };
  // 只有成功执行才是"真实经历"，才允许向权重源要 δ；失败/拒绝无 δ。
  if (outcome === 'ok' && typeof weightSource === 'function') {
    let raw;
    try {
      raw = weightSource(ep);
    } catch {
      raw = null; // 源抛错按无源处理，不编造
    }
    ep.interest_delta = cleanDelta(raw);
  }
  return ep;
}

// 校验单条 episode：id 格式、决策原因、δ 合法性。坏账不进账。
export function validateEpisode(ep) {
  if (!ep || typeof ep !== 'object') return { ok: false, reason: 'episode 非对象' };
  if (!/^ep-[0-9a-f]{8}$/.test(ep.id ?? '')) return { ok: false, reason: '坏 id' };
  if (!String(ep.decision_reason ?? '').trim()) return { ok: false, reason: '无决策原因' };
  const d = ep.interest_delta;
  if (d !== undefined && d !== null) {
    if (typeof d !== 'object' || Array.isArray(d)) return { ok: false, reason: 'δ 非对象' };
    for (const v of Object.values(d)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v === 0 || Math.abs(v) > MAX_DELTA) {
        return { ok: false, reason: '脏 δ' };
      }
    }
  }
  return { ok: true };
}

function episodicPath(root, cfgOrFile) {
  const file = typeof cfgOrFile === 'string'
    ? cfgOrFile
    : (typeof cfgOrFile?.autonomous?.interest?.episodicFile === 'string'
      ? cfgOrFile.autonomous.interest.episodicFile
      : DEFAULT_EPISODIC);
  return path.isAbsolute(file) ? file : path.join(root, file);
}

// 只追加：坏 episode 拒绝入账；同 id 幂等（不重复记）。
export function appendEpisode(root, ep, cfg, fsImpl = fs) {
  const v = validateEpisode(ep);
  if (!v.ok) return { ok: false, reason: v.reason };
  const file = episodicPath(root, cfg);
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const existing = fsImpl.existsSync(file) ? readEpisodes(root, cfg, fsImpl) : [];
  if (existing.some((e) => e.id === ep.id)) return { ok: false, reason: 'duplicate', id: ep.id };
  fsImpl.appendFileSync(file, JSON.stringify(ep) + '\n', 'utf8');
  return { ok: true, id: ep.id, file };
}

// 容错读取：坏行跳过、文件缺失返回空，不抛错（体验层投影基本要求）。
export function readEpisodes(root, cfg, fsImpl = fs) {
  const file = episodicPath(root, cfg);
  try {
    return String(fsImpl.readFileSync(file, 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter((ep) => ep && validateEpisode(ep).ok);
  } catch {
    return [];
  }
}

// 扁平化 δ 列表：每条带 episodeId / ts / action / reason，供 T4 权重卡点回源。
// 无经历的 episode δ 为空对象 → 不产出条目（无源不显示）。
export function listDeltas(root, cfg, fsImpl = fs) {
  const out = [];
  for (const ep of readEpisodes(root, cfg, fsImpl)) {
    for (const [theme, delta] of Object.entries(ep.interest_delta ?? {})) {
      out.push({
        episodeId: ep.id,
        theme,
        delta,
        at: ep.ts,
        action: ep.action,
        reason: ep.decision_reason
      });
    }
  }
  return out;
}

// 时间衰减（2026-12-08）：δ 累积不能只加不减，否则早期被强化过的主题永远压着后面。
// 半衰期按天算，factor = 0.5^(ageDays/halfLifeDays)；halfLifeDays<=0 关闭衰减（旧行为）。
// 只看经历自身 ts，不读现在之外的时间源——同一 at 复算必得同一权重，判据可锁。
const DEFAULT_DECAY_HALF_LIFE_DAYS = 7;

function decayFactor(ts, at, halfLifeDays) {
  if (!(halfLifeDays > 0)) return 1;
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return 1; // 坏时间戳按不衰减处理，不猜
  const ageDays = Math.max(0, (at - t) / 86400000);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

// 权重累积：把真实经历的 δ 按主题累加，供「经历→权重→行为」回源。
// 只从 episodic.jsonl 读，不生成、不估算、不编造；无经历返回空对象。
// opts.at 为参照时刻（默认现在）；opts.halfLifeDays 覆盖配置里的半衰期。
export function aggregateWeights(root, cfg = {}, fsImpl = fs, opts = {}) {
  const node = cfg?.autonomous?.interest ?? {};
  const rawHl = opts.halfLifeDays !== undefined ? opts.halfLifeDays : node.decayHalfLifeDays;
  const hl = Number(rawHl);
  const halfLifeDays = Number.isFinite(hl) && hl >= 0 ? hl : DEFAULT_DECAY_HALF_LIFE_DAYS;
  const atRaw = Number(opts.at);
  const at = Number.isFinite(atRaw) ? atRaw : Date.now();
  const out = {};
  for (const ep of readEpisodes(root, cfg, fsImpl)) {
    const factor = decayFactor(ep.ts, at, halfLifeDays);
    for (const [theme, delta] of Object.entries(ep.interest_delta ?? {})) {
      if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0) continue;
      out[theme] = (out[theme] ?? 0) + delta * factor;
    }
  }
  return out;
}

// 编排入口：成功执行才落经历账；失败/拒绝/冻结一律不入账。
// 注意：本函数只写 episodic.jsonl，绝不碰 audit.jsonl（调用方 MvpRunner 仍照常写审计）。
export function recordInterestDelta(root, {
  intent = {}, execution = {}, at = Date.now(), cfg = {}, fsImpl = fs, theme = null, arc = null
} = {}) {
  const resolved = resolveInterestConfig(cfg, root);
  if (execution.outcome !== 'ok') {
    return { recorded: false, reason: 'no-real-experience', deltas: [] };
  }
  const ep = buildEpisode({ intent, execution, at, theme, arc, weightSource: resolved.weightSource });
  const added = appendEpisode(root, ep, cfg, fsImpl);
  return {
    recorded: added.ok,
    reason: added.ok ? undefined : added.reason,
    episode: added.ok ? ep : null,
    deltas: added.ok ? Object.entries(ep.interest_delta).map(([theme, delta]) => ({
      episodeId: ep.id, theme, delta, reason: ep.decision_reason
    })) : []
  };
}

// 失败的尝试也进经历账（2026-12-25）：
// 原来只有 outcome==='ok' 才落账，结果她 162 条经历里 0 条失败——经历账系统性地只记成功，
// 她自己也就不知道"我试过画画，没成"。这里只记 failed/denied，δ 恒为空，绝不污染兴趣权重。
// 限流：同一动作 6 小时内只记一条，免得撞墙刷屏把真正的经历冲掉。
const ATTEMPT_OUTCOMES = new Set(['failed', 'denied']);
const ATTEMPT_MIN_GAP_MS = 6 * 3600 * 1000;

export function recordAttempt(root, {
  intent = {}, execution = {}, at = Date.now(), cfg = {}, fsImpl = fs, theme = null, arc = null
} = {}) {
  const outcome = String(execution?.outcome || '');
  if (!ATTEMPT_OUTCOMES.has(outcome)) return { recorded: false, reason: 'not-an-attempt' };
  const action = String(intent?.action || '');
  let recent = false;
  try {
    recent = readEpisodes(root, cfg, fsImpl).some((e) => {
      if (String(e?.action || '') !== action) return false;
      if (!ATTEMPT_OUTCOMES.has(String(e?.outcome || ''))) return false;
      const t = Date.parse(e?.ts || '');
      // 时间窗要有方向：只认「历史事件发生在这次之前、且不早于窗口起点」。
      // 用 Math.abs 会把时间戳落在未来（时钟回拨/乱序）的记录也算成「刚试过」，白白吞掉一次记录机会（审查 2026-12-25 收低）。
      const gap = at - t;
      return Number.isFinite(t) && gap >= 0 && gap <= ATTEMPT_MIN_GAP_MS;
    });
  } catch { recent = false; } // 读不到历史就照记，宁可有痕不漏
  if (recent) return { recorded: false, reason: 'cooldown' };
  const ep = buildEpisode({ intent, execution, at, weightSource: null, theme, arc });
  ep.interest_delta = {}; // 失败不带 δ（buildEpisode 已保证；这里再写死一次，防以后被改坏）
  const added = appendEpisode(root, ep, cfg, fsImpl);
  return { recorded: added.ok, reason: added.ok ? undefined : added.reason, episode: added.ok ? ep : null };
}

// ── 真实主题挑选（让自主行为可见，不编造）──────────────────────────────
// 从 interest-seeds.json 的 _ranking（真实日记命中次数）挑当前最活跃主题，
// 用于给自主笔记写入可见内容。无源/坏源一律返回 null，绝不现场编主题。
// 铁律：hits 是现成真实数据，本函数只读取和排序，不生成、不估算、不加权。
const DEFAULT_SEEDS_FILE = 'state/interest-seeds.json';

// 真探索（2026-12-08）：原来「走到下一个主题」是确定性轮转，等于换个顺序打卡。
// 现在按 at 做种子的确定性随机：exploreRate 概率跳开当前最优，从其余主题里按分数
// 轮盘赌抽一个。同 at 必得同结果（判据可锁、日志可复算），不同心跳自然散开。
const DEFAULT_EXPLORE_RATE = 0.25;

function seededUnit(at, salt = 0) {
  let h = (Number(at) ^ (0x9e3779b9 + salt)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// 2026-12-08 亲密度参与主题选择：她最近常聊的人如果出现在主题里，就更愿意往那边想。
// 只读 state/affinity.json 的真实 display 分数；没有账 / 坏文件一律不加权（不编造关系）。
const DEFAULT_AFFINITY_FILE = 'state/affinity.json';

export function readAffinityNames(root, fsImpl = fs) {
  const file = path.join(root || '', DEFAULT_AFFINITY_FILE);
  let j;
  try { j = JSON.parse(fsImpl.readFileSync(file, 'utf8')); } catch { return new Map(); }
  const people = j?.people && typeof j.people === 'object' ? j.people : {};
  const out = new Map();
  for (const [key, val] of Object.entries(people)) {
    const name = String(key).split('::').pop().trim();
    const display = Number(val?.display);
    if (!name || name.length < 2 || !Number.isFinite(display) || display <= 0) continue;
    out.set(name, Math.max(out.get(name) ?? 0, display));
  }
  return out;
}

export function pickTheme(root, cfg = {}, fsImpl = fs, opts = {}) {
  const node = cfg?.autonomous?.interest ?? {};
  const file = typeof node.seedsFile === 'string' && node.seedsFile.trim()
    ? node.seedsFile
    : DEFAULT_SEEDS_FILE;
  const abs = path.isAbsolute(file) ? file : path.join(root, file);
  let j;
  try { j = JSON.parse(fsImpl.readFileSync(abs, 'utf8')); } catch { return null; }
  // 派生太久没重算 → 旧 hits 不再当"当前兴趣"（无 _derivedAt 的旧文件不误杀）。
  const atRawEarly = Number(opts.at);
  const atEarly = Number.isFinite(atRawEarly) ? atRawEarly : Date.now();
  if (interestSeedsStatus(j, cfg, atEarly).stale) return null;
  const rank = Array.isArray(j?._ranking) ? j._ranking : [];
  const valid = [];
  let total = 0;
  for (const r of rank) {
    if (!r || typeof r.seed !== 'string' || !r.seed.trim()) continue;
    const hits = Number(r.hits);
    if (!Number.isFinite(hits) || hits <= 0) continue;
    valid.push({ seed: r.seed.trim(), hits });
    total += hits;
  }
  if (!valid.length || !total) return null;
  const atRaw = Number(opts.at);
  const at = Number.isFinite(atRaw) ? atRaw : Date.now();
  const weighted = node.weightDriven === true;
  const weights = weighted ? aggregateWeights(root, cfg, fsImpl, { at, halfLifeDays: opts.halfLifeDays }) : {};
  const scored = valid.map((r) => {
    // 基线来自真实日记命中占比；累积权重来自真实经历 δ（已按半衰期衰减）。
    // score = 基线 - 累积权重：被强化过的主题降权，让经历真正改变下一次行为。
    const baseline = r.hits / total;
    const accumulated = weights[r.seed] ?? 0;
    return { seed: r.seed, hits: r.hits, score: weighted ? baseline - accumulated : baseline, accumulated };
  });
  // 亲密度加权：只有主题文本里出现熟人名字才加，multiplier = 1 + 0.25×亲密度(归一 0~1)。
  // 没匹配到名字就不乘（multiplier=1），保证没有 affinity 账的环境行为与旧版逐位一致。
  const affinityOn = node.affinityBias !== false;
  const names = affinityOn ? readAffinityNames(root, fsImpl) : new Map();
  for (const s of scored) {
    let bias = 0;
    for (const [name, display] of names) {
      if (s.seed.includes(name)) bias = Math.max(bias, Math.min(1, display / 100));
    }
    s.affinityBias = Math.round(bias * 1000) / 1000;
    s.final = s.score * (1 + 0.25 * bias);
  }
  let best = scored[0];
  for (const s of scored) {
    if (s.final > best.final || (s.final === best.final && s.hits > best.hits)) best = s;
  }
  let chosen = best;
  let explored = false;
  const rateRaw = Number(node.exploreRate);
  const exploreRate = Number.isFinite(rateRaw) ? Math.min(1, Math.max(0, rateRaw)) : DEFAULT_EXPLORE_RATE;
  if (weighted && exploreRate > 0 && scored.length > 1 && seededUnit(at, 0x5eed) < exploreRate) {
    // 探索=不选当前最优；其余主题按分数做轮盘赌，低分主题也有机会被摸到。
    const pool = scored.filter((s) => s.seed !== best.seed);
    const poolWeights = pool.map((s) => Math.max(0.0001, s.final));
    const sum = poolWeights.reduce((a, b) => a + b, 0);
    let pick = seededUnit(at, 0x51ed) * sum;
    chosen = pool[pool.length - 1];
    for (let i = 0; i < pool.length; i++) {
      if ((pick -= poolWeights[i]) <= 0) { chosen = pool[i]; break; }
    }
    explored = true;
  }
  const round4 = (n) => Math.round(n * 10000) / 10000;
  return {
    text: chosen.seed,
    hits: chosen.hits,
    source: abs,
    score: round4(chosen.score),
    accumulated: round4(chosen.accumulated),
    affinityBias: round4(chosen.affinityBias ?? 0),
    weightDriven: weighted,
    explored
  };
}

// 把真实主题渲染进笔记正文。只有 pickTheme 拿到真实源才写主题行；
// 无源时不写假主题，回落到带"自主探索（无兴趣源）"标注的空壳，诚实留空。
// body（2026-12-07）：模型生成的生活正文；为空时保持旧模板输出不变（向后兼容）。
export function renderNoteBody({ at = Date.now(), reason = '', theme = null, body = '' } = {}) {
  const lines = ['# 自主探索笔记', '', `- 时间：${new Date(at).toISOString()}`];
  if (theme && theme.text) lines.push(`- 兴趣：${theme.text}（日记命中 ${theme.hits} 次，来源 ${theme.source}）`);
  else lines.push('- 兴趣：无兴趣源（诚实留空，不编造主题）');
  lines.push(`- 原因：${reason || '自主探索'}`);
  const extra = String(body ?? '').trim();
  if (extra) lines.push('', extra);
  return lines.join('\n') + '\n';
}

export const DEFAULTS = { episodicFile: DEFAULT_EPISODIC, maxDelta: MAX_DELTA };
