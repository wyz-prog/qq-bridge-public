// 监察组（2026-11-17）
//
// 老大要的：「以后任务有需要观察几天才知道生没生效、有没有问题的，就交给监察组，
// 有问题我在控制台面板可以直接看到」。
//
// 和「待跟进台账」的分工（library-followups.mjs）：
//   · 待跟进 = 还没做的事，按「挂了多久没人动」催办；
//   · 监察组 = 已经做完、但效果要等真实消息/数据才能判的变更，按「观察期到没到」提醒复查。
//   两者都进控制台，但生命周期不同，所以单独一份台账 state/watchlist.json。
//
// 字段：title / project / criteria（什么算通过、什么算异常）/ startedAt / dueAt /
//       status（observing | passed | failed）/ verdictAt / note / source
// 判定只记事实：结论必须带一句证据（note），不猜。
//
// CLI（agent 登记用）：
//   node scripts/watchlist.mjs list
//   node scripts/watchlist.mjs review                # 只读：哪条数据够可推进 / 还差什么 / 写回哪
//   node scripts/watchlist.mjs collect               # 手动采一次（桥接也每 10 分钟自动采）
//   node scripts/watchlist.mjs add "复读闸门窗口改 10 秒" --days=3 --project=QQ微信桥接 --criteria="群里不再复读同一句"
//   node scripts/watchlist.mjs add "..." --collect-source=log-present --collect-path=state/bridge.log --collect-pattern="感知种子跳过" --target-card=本地数字生命 --target-section=最近更新
//   node scripts/watchlist.mjs verdict <id> passed|failed --note="桥接日志 3 天 0 次复读拦截"
//   node scripts/watchlist.mjs retire <id> --reason="证据不足/场景不再存在" --review-days=90
//   node scripts/watchlist.mjs stale                 # 只读：僵死候选 + 季度退出预算建议
//   node scripts/watchlist.mjs reopen <id>
//   node scripts/watchlist.mjs remove <id>
//
// 合法退出（2026-11-20，借鉴 postmortem 的 documented non-action）：
// 有些项既不该判通过也不该判异常——观察期过了、判据本身没价值或场景已不存在。
// 以前只能删（信息丢失）或硬判（action-rate 虚高）。现在 retire 留理由 + 复审日，
// 复审日到了会重新进 stale 候选，不会变成永远沉底的死条目。绝不自动删。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyItem } from './audit-check-inventory.mjs';

const STATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'state');
export const WATCH_FILE = path.join(STATE_DIR, 'watchlist.json');
const TOOL_LOG = path.join(STATE_DIR, 'tool-calls.jsonl');
const AI_SENT = path.join(STATE_DIR, 'ai-sent.json');
// 执行层数据源（2026-11-30 老大令「给监察组补执行层」）：
// 观察项的判据不该只能是散文——压缩成功率、隔离状态这些「到期必须看数字」的东西
// 直接从已有落盘文件读，不额外发请求、不额外写文件。
// DSH_HOME 可覆盖：DSH 搬过盘（11-26 从 C 迁 D），写死 ~/.dsh 会在搬家后静默读空。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const COMPACTIONS = path.join(DSH_HOME, 'worlds', process.env.DSH_WORLD || 'default', 'compactions.jsonl');
const TIER_SELECTION = path.join(STATE_DIR, 'tier-selection.json');
// 隔离快照的「还能不能信」窗口：桥接每 15s 落盘，超过 10 分钟说明桥接没在跑，
// 此时读到的 blocked 是陈数据——拿它判「已解封」等于假绿，一律当测不到。
const TIER_SNAPSHOT_MAX_AGE_MS = 10 * 60_000;
const MAX_ITEMS = 300;
const DEFAULT_DAYS = 3;
const DEFAULT_REVIEW_DAYS = 90;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
// 采集历史（2026-12-08）：监察组的「数据够没够」不该靠人重读散文。
// 采集快照只追加 state/watch-metrics.jsonl，复查读最新一条；超过 2MB 留最后 2000 行。
export const WATCH_HISTORY = path.join(STATE_DIR, 'watch-metrics.jsonl');
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const HISTORY_KEEP_LINES = 2000;

function blank() {
  return { version: 1, updatedAt: null, items: [] };
}

export function loadWatchlist(file = WATCH_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && Array.isArray(j.items) ? j : blank();
  } catch {
    return blank();
  }
}

function save(list, file = WATCH_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 1), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function clean(v, n) {
  return String(v ?? '').trim().slice(0, n);
}

// ── 数据指标（2026-11-17，2026-11-30 补执行层）────────────────────────────
// 「有些任务要看数据才知道有没有问题」，比如工具调用频率。指标只读本地状态文件，
// 不额外发请求、不写任何文件；口径写死在 source 里，避免每人一套算法：
//   toolCalls       → state/tool-calls.jsonl 里窗口内的调用条数（可按 tool 名包含匹配）
//   aiSent          → state/ai-sent.json 里窗口内实际发出的消息条数（可按会话 key 匹配）
//   compactionRate  → ~/.dsh/worlds/<world>/compactions.jsonl 窗口内**压缩成功率 %**
//   compactionFail  → 同文件窗口内失败条数
//   tierBlocked     → state/tier-selection.json 里被隔离/冷却的档数（match 可写全档名，
//                     也可写 `modelscope/` 这样的前缀统计某厂家被封几档）
// target 可选：有 target 时按 op（默认 >=）判达标；没有就只展示数值。
// 为什么要后三个（2026-11-30 老大令「给监察组补执行层」）：61 条观察里只有 1 条可机器判，
// 其余全是散文判据，到期只能靠人重读再推理；而真正要盯的「压缩成功率」「这档解封没」
// 恰好都已有落盘文件，读一下就能出数——不该让人肉当解析器。

function readSafe(file) {
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_SOURCE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

const MEASURE_SOURCES = ['toolCalls', 'aiSent', 'compactionRate', 'compactionFail', 'tierBlocked'];

export function normalizeMeasure(m) {
  if (!m || typeof m !== 'object') return null;
  const source = clean(m.source, 20);
  if (!MEASURE_SOURCES.includes(source)) return null;
  const target = Number(m.target);
  const minSamples = Number(m.minSamples) > 0 ? Math.min(1000, Math.floor(Number(m.minSamples))) : 3;
  const baseline = m.baseline !== null && m.baseline !== undefined && String(m.baseline).trim() !== '' && Number.isFinite(Number(m.baseline))
    ? Number(m.baseline)
    : null;
  return {
    source,
    match: clean(m.match, 80),
    windowHours: Number(m.windowHours) > 0 ? Math.min(24 * 30, Number(m.windowHours)) : 24,
    target: Number.isFinite(target) && String(m.target ?? '').trim() !== '' ? target : null,
    op: m.op === '<=' ? '<=' : '>=',
    minSamples,
    baseline,
  };
}

function countToolCalls(match, sinceMs, untilMs = Infinity) {
  const text = readSafe(TOOL_LOG);
  if (!text) return null;
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const t = Date.parse(e?.time || '');
    if (!Number.isFinite(t) || t < sinceMs || t >= untilMs) continue;
    if (match && !String(e?.tool || '').includes(match)) continue;
    n++;
  }
  return n;
}

function countAiSent(match, sinceMs, untilMs = Infinity) {
  const text = readSafe(AI_SENT);
  if (!text) return null;
  let j;
  try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
  const entries = Array.isArray(j?.entries) ? j.entries : [];
  let n = 0;
  for (const e of entries) {
    const t = Number(e?.at) || 0;
    if (!t || t < sinceMs || t >= untilMs) continue;
    if (match && !String(e?.k || '').includes(match)) continue;
    n++;
  }
  return n;
}

/** 压缩成功率：窗口内 ok/(ok+fail)×100，同时带回样本数（少到不能判时标记证据不足）。 */
function compactionStats(sinceMs, untilMs = Infinity) {
  const text = readSafe(COMPACTIONS);
  if (!text) return null;
  let ok = 0;
  let fail = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const t = Date.parse(e?.time || '');
    if (!Number.isFinite(t) || t < sinceMs || t >= untilMs) continue;
    if (e.ok === false) fail++;
    else ok++;
  }
  return { ok, fail, total: ok + fail };
}

/**
 * 隔离/冷却档数。match 三种写法：
 *   `modelscope/ZhipuAI/GLM-5.2`（全档名）→ 返回 0/1
 *   `modelscope/`（含斜杠且以斜杠结尾）→ 该厂家被封几档
 *   空 → 全链被封几档
 * 快照超过 10 分钟视为测不到（桥接没在跑）：陈旧的 blocked=false 会被误当成「已解封」，
 * 那是假绿，比不给数据更糟。
 */
function tierBlockedCount(match, nowMs) {
  const text = readSafe(TIER_SELECTION);
  if (!text) return null;
  let j;
  try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
  const tiers = Array.isArray(j?.tiers) ? j.tiers : null;
  if (!tiers) return null;
  const at = Number(j.at) || 0;
  if (!at || nowMs - at > TIER_SNAPSHOT_MAX_AGE_MS) {
    return { value: null, samples: 0, stale: true, snapshotAgeSec: at ? Math.round((nowMs - at) / 1000) : null };
  }
  const key = String(match || '');
  const picked = key
    ? tiers.filter((t) => {
      const tier = String(t?.tier || '');
      if (key.endsWith('/')) return tier.startsWith(key);
      return tier === key || tier.includes(key);
    })
    : tiers;
  const blocked = picked.filter((t) => t && (t.blocked === true || t.selectable === false));
  return { value: blocked.length, samples: picked.length, blockedTiers: blocked.map((t) => String(t.tier)) };
}

export function computeMeasure(measure, now = Date.now()) {
  const m = normalizeMeasure(measure);
  if (!m) return null;
  const since = now - m.windowHours * 3600000;
  let value;
  let samples;
  let extra = null;
  if (m.source === 'toolCalls' || m.source === 'aiSent') {
    value = m.source === 'toolCalls' ? countToolCalls(m.match, since) : countAiSent(m.match, since);
    samples = value;
  } else if (m.source === 'compactionRate' || m.source === 'compactionFail') {
    const st = compactionStats(since);
    samples = st ? st.total : null;
    if (!st) value = null;
    else value = m.source === 'compactionRate'
      ? (st.total ? Math.round((st.ok / st.total) * 1000) / 10 : null)
      : st.fail;
  } else {
    const tb = tierBlockedCount(m.match, now);
    if (!tb) value = null;
    else {
      value = tb.value;
      samples = tb.samples;
      extra = tb.stale ? { stale: true, snapshotAgeSec: tb.snapshotAgeSec } : (tb.blockedTiers?.length ? { blockedTiers: tb.blockedTiers } : null);
    }
  }
  if (value === null || value === undefined) return { ...m, value: null, met: null, tooThin: false, deltaPct: null, samples: null, ...(extra || {}) };
  // 一条都没匹配到 ≠ 达标。2026-11-30 实测踩到：`tierBlocked` 写 `modelscope/Qwen/...`，
  // 但快照只含「链上解析出来的档」，Qwen 不在任何链上 → 匹配 0 条 → 竟判「封 0 档，达标」，
  // 是最典型的假绿。样本为 0 一律判「测不到」，不给出结论。
  const noEvidence = samples === 0;
  const met = (noEvidence || m.target === null) ? null : (m.op === '<=' ? value <= m.target : value >= m.target);
  // 基线对比：登记时快照「上一个同长窗口」的值，面板看涨跌而不是拍固定目标
  const deltaPct = m.baseline !== null && m.baseline > 0 ? Math.round(((value - m.baseline) / m.baseline) * 1000) / 10 : null;
  // 证据门槛：窗口内样本太薄时给「证据不足」标记，可以在面板上拦一道，不自动判死。
  // tierBlocked 例外：它问的是「这一档现在什么状态」，匹配到 1 条就是完整答案，
  // 不该因为「1 < 3 个样本」被标成证据不足——那条只有 0 条匹配才算测不到。
  const tooThin = m.source === 'tierBlocked'
    ? noEvidence
    : (noEvidence || (samples !== null && samples < m.minSamples));
  return { ...m, value, met, baseline: m.baseline, deltaPct, tooThin, samples, ...(extra || {}) };
}

/** 只算「上一个同长窗口」的数值，用于登记时快照基线（tierBlocked 是瞬时状态，不做基线）。 */
function rawMeasureValue(m, sinceMs, untilMs = Infinity) {
  if (m.source === 'toolCalls') return countToolCalls(m.match, sinceMs, untilMs);
  if (m.source === 'aiSent') return countAiSent(m.match, sinceMs, untilMs);
  if (m.source === 'compactionRate' || m.source === 'compactionFail') {
    const st = compactionStats(sinceMs, untilMs);
    if (!st) return null;
    if (m.source === 'compactionFail') return st.fail;
    return st.total ? Math.round((st.ok / st.total) * 1000) / 10 : null;
  }
  return null;
}

// ── 采集计划（collect）+ 落点（target）（2026-12-08）─────────────────────────
// 老大要的：「再次核查时，它能直接去继续推进那些需要收集数据才能推进的项目」。
// 以前的监察项只有散文判据：到期了人还得重读一遍，再手动翻日志/状态文件。
// 现在每条可以挂两样东西：
//   collect：采什么、怎么算够（复用 measure 词表 + 文件/日志检查：存在性、单关键词、
//            多关键词同行、正则取数、JSON 字段、数组字段齐全）。桥接每 10 分钟采一次，
//            快照只追加 state/watch-metrics.jsonl；采不到就是采不到，不编数。
//   target ：数够了该写回哪（项目卡 / 段 / 字段），复查时直接告诉你落点。
// 和 measure 的分工：measure 是「面板实时值」，collect 是「定期留痕 + 判够没够」，不重复。
// 更全的观测引擎在 scripts/butler.mjs（还有 http-json 等），但它模块末尾无条件 main()，
// import 即执行，所以这里做自包含小评估器；将来 butler 拆成可 import 的库，再把词表并过去。

const CHECK_SOURCES = ['log-present', 'log-absent', 'file-exists', 'json-file', 'lines-match', 'log-number', 'json-all-have'];
const COLLECT_SOURCES = [...MEASURE_SOURCES, ...CHECK_SOURCES];

/** 落点：{card, section, field}。card 必填，其余有默认。 */
export function normalizeTarget(t) {
  if (!t || typeof t !== 'object') return null;
  const card = clean(t.card, 120);
  if (!card) return null;
  return { card, section: clean(t.section, 40) || '最近更新', field: clean(t.field, 40) };
}

/** 采集计划。文件型检查没给 path 等于没配——不空跑，避免每 10 分钟产生假绿。 */
export function normalizeCollect(c) {
  if (!c || typeof c !== 'object') return null;
  const source = clean(c.source, 20);
  if (!COLLECT_SOURCES.includes(source)) return null;
  const isMeasure = MEASURE_SOURCES.includes(source);
  const p = clean(c.path, 300);
  if (!isMeasure && !p) return null;
  const target = Number(c.target);
  // 多关键词：数组或 `a|b` 字符串，全部命中才算数（单关键词仍走 pattern）。
  const patterns = Array.isArray(c.patterns)
    ? c.patterns.map((x) => clean(x, 120)).filter(Boolean).slice(0, 6)
    : typeof c.patterns === 'string' && c.patterns.trim()
      ? c.patterns.split('|').map((s) => s.trim()).filter(Boolean).slice(0, 6)
      : clean(c.pattern, 200) ? [clean(c.pattern, 200)] : [];
  const numberPattern = clean(c.numberPattern, 200);
  const field = clean(c.field, 60);
  if (source === 'lines-match' && !patterns.length) return null;
  if (source === 'log-number' && !numberPattern) return null;
  if (source === 'json-all-have' && (!clean(c.jsonPath, 120) || !field)) return null;
  return {
    source,
    match: clean(c.match, 80),
    windowHours: Number(c.windowHours) > 0 ? Math.min(24 * 30, Number(c.windowHours)) : 24,
    target: Number.isFinite(target) && String(c.target ?? '').trim() !== '' ? target : null,
    op: c.op === '<=' ? '<=' : '>=',
    minSamples: Number(c.minSamples) > 0 ? Math.min(1000, Math.floor(Number(c.minSamples))) : 3,
    path: p,
    jsonPath: clean(c.jsonPath, 120),
    pattern: clean(c.pattern, 200),
    patterns,
    mode: c.mode === 'anywhere' ? 'anywhere' : 'same-line',
    numberPattern,
    field,
    enoughWhen: c.enoughWhen === 'days' ? 'days' : 'met',
    days: Number(c.days) > 0 ? Math.min(90, Number(c.days)) : DEFAULT_DAYS,
  };
}

function labelTarget(t) {
  return `《${t.card}》·${t.section}${t.field ? '/' + t.field : ''}`;
}

function resolvePath(p) {
  if (!p) return '';
  return path.isAbsolute(p) ? p : path.resolve(STATE_DIR, '..', p);
}

function countLines(text, pattern) {
  let n = 0;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (pattern && !line.includes(pattern)) continue;
    n++;
  }
  return n;
}

function jsonGet(obj, dot) {
  if (!dot) return obj;
  let cur = obj;
  for (const k of String(dot).split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[k];
  }
  return cur;
}

function compareToTarget(value, c) {
  if (c.target === null || value === null || value === undefined) return null;
  return c.op === '<=' ? value <= c.target : value >= c.target;
}

/** 多关键词：same-line（默认）要求同一行全中；anywhere 要求每个关键词在文件里都出现，取最少命中数。 */
function matchPatterns(text, patterns, mode = 'same-line') {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  const counts = patterns.map((p) => lines.filter((l) => l.includes(p)).length);
  if (mode !== 'anywhere') {
    let n = 0;
    for (const line of lines) if (patterns.every((p) => line.includes(p))) n++;
    return { value: n, counts, mode: 'same-line' };
  }
  return { value: Math.min(...counts), counts, mode: 'anywhere' };
}

function describeMeasure(m) {
  if (!m || m.value === null || m.value === undefined) return '指标测不到';
  const parts = [`${m.source}${m.match ? '(' + m.match + ')' : ''} 近${m.windowHours}h=${m.value}`];
  if (m.samples !== null && m.samples !== undefined) parts.push(`样本 ${m.samples}`);
  if (m.target !== null && m.target !== undefined) parts.push(`目标 ${m.op}${m.target} ${m.met ? '达标' : '未达标'}`);
  if (m.baseline !== null && m.baseline !== undefined) parts.push(`基线 ${m.baseline}`);
  if (m.stale) parts.push('快照过期');
  return parts.join('，');
}

/** 采一次：只读本地文件/状态，不发请求、不改台账。 */
function evalCollect(c, now) {
  const base = {
    source: c.source,
    match: c.match || null,
    path: c.path || null,
    pattern: c.pattern || null,
    patterns: c.patterns?.length ? c.patterns : null,
    jsonPath: c.jsonPath || null,
  };
  if (MEASURE_SOURCES.includes(c.source)) {
    const m = computeMeasure(c, now);
    if (!m) return { ...base, value: null, samples: null, met: null, tooThin: false, detail: '指标算不出来' };
    return { ...base, value: m.value, samples: m.samples, met: m.met, tooThin: !!m.tooThin, detail: describeMeasure(m) };
  }
  const file = resolvePath(c.path);
  if (c.source === 'file-exists') {
    const exists = fs.existsSync(file);
    return {
      ...base, value: exists ? 1 : 0, samples: 1, met: exists, tooThin: false,
      detail: exists ? `文件存在：${c.path}` : `文件不存在：${c.path}`,
    };
  }
  const text = readSafe(file);
  if (text === null) {
    return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: `读不到：${c.path}` };
  }
  if (c.source === 'json-file' || c.source === 'json-all-have') {
    let j;
    try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch {
      return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: 'JSON 解析失败' };
    }
    if (c.source === 'json-all-have') {
      const arr = jsonGet(j, c.jsonPath);
      if (!Array.isArray(arr)) {
        return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: `${c.jsonPath} 不是数组` };
      }
      const missing = arr.filter((e) => !String(e?.[c.field] ?? '').trim()).length;
      return {
        ...base, value: arr.length - missing, samples: arr.length,
        met: arr.length > 0 && missing === 0, tooThin: arr.length === 0,
        detail: `${arr.length - missing}/${arr.length} 条有 ${c.field}`,
      };
    }
    const v = jsonGet(j, c.jsonPath);
    if (v === undefined) return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: `取不到字段 ${c.jsonPath || '(根)'}` };
    const num = Number(v);
    if (!Number.isFinite(num)) {
      return { ...base, value: null, samples: 1, met: null, tooThin: false, detail: `字段不是数字：${String(v).slice(0, 40)}` };
    }
    return { ...base, value: num, samples: 1, met: compareToTarget(num, c), tooThin: false, detail: `${c.jsonPath || '(根)'}=${num}` };
  }
  if (c.source === 'lines-match') {
    const r = matchPatterns(text, c.patterns, c.mode);
    const n = r.value;
    const met = c.target !== null ? compareToTarget(n, c) : n > 0;
    const hits = c.patterns.map((p, idx) => `${p}×${r.counts[idx]}`).join(' / ');
    return {
      ...base, value: n, samples: n, met, tooThin: n > 0 && n < c.minSamples,
      detail: n ? `命中 ${n}（${hits}）` : `未全部命中（${hits}）`,
    };
  }
  if (c.source === 'log-number') {
    let re;
    try { re = new RegExp(c.numberPattern, 'g'); } catch {
      return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: '正则写错了' };
    }
    let m;
    let hits = 0;
    let last = null;
    while ((m = re.exec(text))) {
      hits++;
      const num = Number(m[1] ?? m[0]);
      if (Number.isFinite(num)) last = num;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (last === null) {
      return { ...base, value: null, samples: 0, met: null, tooThin: true, detail: `没匹配到数字（${c.numberPattern}）` };
    }
    return {
      ...base, value: last, samples: hits, met: compareToTarget(last, c), tooThin: false,
      detail: `最近一次 ${last}（命中 ${hits} 处）`,
    };
  }
  const n = countLines(text, c.pattern);
  if (c.source === 'log-absent') {
    return {
      ...base, value: n, samples: Math.max(1, n), met: n === 0, tooThin: false,
      detail: n ? `仍出现 ${n} 行` : '未再出现',
    };
  }
  const met = c.target !== null ? compareToTarget(n, c) : n > 0;
  return {
    ...base, value: n, samples: n, met, tooThin: n > 0 && n < c.minSamples,
    detail: n ? `命中 ${n} 行` : '未命中',
  };
}

function appendHistory(historyFile, lines) {
  try {
    fs.mkdirSync(path.dirname(historyFile), { recursive: true });
    fs.appendFileSync(historyFile, lines.join('\n') + '\n', 'utf8');
    const st = fs.statSync(historyFile);
    if (st.size > MAX_HISTORY_BYTES) {
      const keep = fs.readFileSync(historyFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-HISTORY_KEEP_LINES);
      const tmp = `${historyFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, keep.join('\n') + '\n', 'utf8');
      fs.renameSync(tmp, historyFile);
    }
    return true;
  } catch {
    return false;
  }
}

/** 读采集历史，按 id 分组（顺序即时间顺序）。 */
export function loadHistory(historyFile = WATCH_HISTORY) {
  const map = new Map();
  const text = readSafe(historyFile);
  if (!text) return map;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const id = String(e?.id || '');
    if (!id) continue;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(e);
  }
  return map;
}

export { labelTarget };

/**
 * 给所有「观察中 + 配了 collect」的条目采一次，快照追加进历史。
 * 桥接每 10 分钟调它；单条失败只跳过该条，不影响其它条、不影响桥接。
 */
export function collectDueItems({ now = Date.now(), file = WATCH_FILE, historyFile = WATCH_HISTORY } = {}) {
  const list = loadWatchlist(file);
  const wanted = list.items.filter((i) => i.status === 'observing' && i.collect);
  if (!wanted.length) return { ok: true, collected: 0, skipped: 0, items: [] };
  const lines = [];
  const collected = [];
  let skipped = 0;
  for (const i of wanted) {
    const c = normalizeCollect(i.collect);
    if (!c) { skipped++; continue; }
    let ev;
    try { ev = evalCollect(c, now); } catch { skipped++; continue; }
    const snap = {
      at: now,
      id: i.id,
      project: i.project || '',
      title: String(i.title || '').slice(0, 120),
      ...ev,
    };
    lines.push(JSON.stringify(snap));
    collected.push(snap);
  }
  if (lines.length && !appendHistory(historyFile, lines)) {
    return { ok: false, error: '采集历史写入失败', collected: 0, skipped, items: [] };
  }
  return { ok: true, collected: collected.length, skipped, items: collected };
}

/** 给已有观察项补/改采集计划、落点与判据（只为观察中的条目服务；已结案先 reopen）。 */
export function setSpec(id, { collect, target, criteria, note, clear = false, now = Date.now(), file = WATCH_FILE } = {}) {
  const list = loadWatchlist(file);
  const item = list.items.find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '没有这一条' };
  if (item.status !== 'observing') return { ok: false, error: '只有观察中的条目能改采集/落点（先 reopen）' };
  if (note !== undefined) item.note = clean(note, 300);
  if (clear) {
    delete item.collect;
    delete item.target;
  } else {
    if (criteria !== undefined) {
      const cx = clean(criteria, 300);
      if (cx.length < 4) return { ok: false, error: '新判据太短' };
      item.criteria = cx;
    }
    if (collect !== undefined) {
      const cc = normalizeCollect(collect);
      if (!cc) return { ok: false, error: '采集配置不合法（source 不认，或文件型没给 path）' };
      item.collect = cc;
    }
    if (target !== undefined) {
      const tt = normalizeTarget(target);
      if (!tt) return { ok: false, error: '落点不合法（card 必填）' };
      item.target = tt;
    }
  }
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item } : { ok: false, error: '台账写入失败' };
}

function guessPaths(item) {
  const text = [item.criteria, item.source, item.note].filter(Boolean).join(' ');
  const found = new Set();
  const re = /((?:[A-Za-z]:[\\/]|(?:state|scripts|src|config)[\\/])[^\s，。；、）)\]]+\.(?:jsonl|json|log|md|mjs|txt))/g;
  let m;
  while ((m = re.exec(text)) && found.size < 3) found.add(m[1].replace(/[\\/]+$/, ''));
  return [...found];
}

/**
 * 只读复查：每条观察项「数据够没够、还差什么、该写回哪」。
 * 状态：ready（可推进）/ not-yet（采到了但没达标）/ thin（证据不足）/
 *       no-data（配了采集还没快照）/ no-spec（没配采集，判据还是散文）。
 * overdue 单独标记，不吞掉数据状态——到期又已够的，正是该先推进的。
 */
export function reviewWatchlist({ now = Date.now(), file = WATCH_FILE, historyFile = WATCH_HISTORY } = {}) {
  const list = loadWatchlist(file);
  const hist = loadHistory(historyFile);
  const items = list.items.filter((i) => i.status === 'observing').map((i) => {
    const dueAt = Number(i.dueAt) || 0;
    const overdue = dueAt > 0 && now > dueAt;
    const c = normalizeCollect(i.collect);
    const target = normalizeTarget(i.target);
    const recs = hist.get(String(i.id)) || [];
    const latest = recs.length ? recs[recs.length - 1] : null;
    const out = {
      id: i.id,
      project: i.project || '',
      title: i.title,
      dueAt,
      overdue,
      dueInDays: dueAt > 0 ? Math.round(((dueAt - now) / 86400000) * 10) / 10 : null,
      target,
      collect: c,
      latest,
      latestAgeHours: latest ? Math.round(((now - Number(latest.at || 0)) / 3600000) * 10) / 10 : null,
      state: 'no-spec',
      action: '',
    };
    if (!c) {
      out.action = i.collect
        ? '采集配置读不懂（source/path 不合法），先修正 collect'
        : '还不能自动判：先给这条配采集（--collect-source + --collect-path 或 --metric）';
      out.action += target ? `；落点 ${labelTarget(target)}` : '；落点也没配，建议写项目卡「最近更新」';
      out.suggestPaths = guessPaths(i);
      return out;
    }
    if (!latest) {
      out.state = 'no-data';
      out.action = `已配采集（${c.source}${c.path ? '：' + c.path : c.match ? '：' + c.match : ''}），还没有快照；跑 node scripts/watchlist.mjs collect 采一次`;
      return out;
    }
    if (c.enoughWhen === 'days') {
      const first = Number(recs[0]?.at || latest.at || 0);
      const spanDays = Math.round(((Number(latest.at || 0) - first) / 86400000) * 10) / 10;
      out.spanDays = spanDays;
      if (spanDays >= c.days) {
        out.state = 'ready';
        out.action = `已连续采集 ${spanDays} 天（≥${c.days}）→ 可推进`;
      } else {
        out.state = 'not-yet';
        out.action = `还差 ${Math.round((c.days - spanDays) * 10) / 10} 天采集（当前 ${spanDays}/${c.days}）`;
      }
    } else if (latest.tooThin) {
      // 证据不足优先于「碰巧达标」：样本没到门槛就下结论，就是假绿。
      out.state = 'thin';
      out.action = `证据不足：${latest.detail || `样本 ${latest.samples}`} → 继续观察，别下结论`;
    } else if (latest.met === true) {
      out.state = 'ready';
      out.action = `数据已够：${latest.detail || '达标'}`;
    } else if (latest.met === false) {
      out.state = 'not-yet';
      out.action = `未达标：${latest.detail || '值不满足'}${c.target !== null ? `（目标 ${c.op}${c.target}）` : ''}`;
    } else {
      out.state = 'no-data';
      out.action = `最新快照测不到：${latest.detail || '值为空'}`;
    }
    if (out.state === 'ready' || out.state === 'not-yet') {
      out.action += target ? `；写回 ${labelTarget(target)}` : '；没配落点（target），建议补项目卡位置';
    }
    if (overdue) out.action += '；观察期已过，这次复查优先做';
    if (out.latestAgeHours !== null && out.latestAgeHours > 24) out.action += `；最新快照是 ${out.latestAgeHours}h 前的（桥接没跑？）`;
    return out;
  });
  const rank = { ready: 0, 'not-yet': 1, thin: 2, 'no-data': 3, 'no-spec': 4 };
  items.sort((a, b) => rank[a.state] - rank[b.state] || (b.overdue - a.overdue) || (a.dueAt || 0) - (b.dueAt || 0));
  const count = (st) => items.filter((i) => i.state === st).length;
  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    summary: {
      observing: items.length,
      ready: count('ready'),
      'not-yet': count('not-yet'),
      thin: count('thin'),
      'no-data': count('no-data'),
      'no-spec': count('no-spec'),
      overdue: items.filter((i) => i.overdue).length,
    },
    items,
  };
}

/** 登记一条待观察变更。days 缺省 3 天；dueAt 也可直接给（毫秒时间戳）。 */
export function addItem({ title, project = '', days, criteria = '', source = '', note = '', dueAt, measure, collect, target, now = Date.now(), file = WATCH_FILE } = {}) {
  const t = clean(title, 160);
  if (t.length < 2) return { ok: false, error: '标题太短' };
  const list = loadWatchlist(file);
  const dup = list.items.find((i) => i.status === 'observing' && String(i.title).trim() === t);
  if (dup) return { ok: true, item: dup, duplicated: true };
  const d = Number(days) > 0 ? Number(days) : DEFAULT_DAYS;
  const due = Number(dueAt) > 0 ? Number(dueAt) : now + d * 86400000;
  const item = {
    id: `w-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: t,
    project: clean(project, 40),
    criteria: clean(criteria, 300),
    source: clean(source, 200),
    note: clean(note, 300),
    status: 'observing',
    startedAt: now,
    dueAt: due,
    verdictAt: null,
  };
  const mm = normalizeMeasure(measure);
  if (mm) {
    // 登记时快照基线：上一个同长窗口的同一指标，之后看涨跌
    const span = mm.windowHours * 3600000;
    const base = rawMeasureValue(mm, now - 2 * span, now - span);
    if (base !== null) mm.baseline = base;
    item.measure = mm;
  }
  const tt = normalizeTarget(target);
  if (tt) item.target = tt;
  const cc = normalizeCollect(collect);
  if (cc) {
    item.collect = cc;
    // 指标型 collect 顺带当 measure：面板实时值和历史快照共用一套算法，不维护两份口径。
    if (!item.measure && MEASURE_SOURCES.includes(cc.source)) {
      const mm2 = normalizeMeasure(cc);
      if (mm2) {
        const span = mm2.windowHours * 3600000;
        const base = rawMeasureValue(mm2, now - 2 * span, now - span);
        if (base !== null) mm2.baseline = base;
        item.measure = mm2;
      }
    }
  }
  list.items.push(item);
  if (list.items.length > MAX_ITEMS) list.items = list.items.slice(-MAX_ITEMS);
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item } : { ok: false, error: '台账写入失败' };
}

/** 记录结论：passed / failed，必须带证据 note。 */
export async function setVerdict(id, verdict, note = '', { now = Date.now(), file = WATCH_FILE, manualFile } = {}) {
  const v = verdict === 'passed' || verdict === 'failed' ? verdict : '';
  if (!v) return { ok: false, error: '结论只能是 passed 或 failed' };
  const evidence = clean(note, 300);
  if (!evidence) return { ok: false, error: '结论必须带证据（note）' };
  const list = loadWatchlist(file);
  const item = list.items.find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '没有这一条' };
  item.status = v;
  item.verdictAt = now;
  item.note = evidence;
  // 已转进「待跟进」的，结论一落就算处理完，从待跟进里撤掉
  if (item.escalatedManualId) {
    try {
      const { removeManual } = await import('./library-followups.mjs');
      await removeManual(item.escalatedManualId, { file: manualFile });
    } catch { /* 撤不掉也不影响结论 */ }
    item.escalatedManualId = null;
  }
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item } : { ok: false, error: '台账写入失败' };
}

/**
 * 合法退出（documented non-action）：既判不了通过也判不了异常时，留理由 + 复审日退出观察。
 * 不删条目、不伪造 passRate；复审日过了会重新进 stale 候选。
 */
export async function retireItem(id, reason, { now = Date.now(), file = WATCH_FILE, manualFile, reviewDays = DEFAULT_REVIEW_DAYS } = {}) {
  const why = clean(reason, 300);
  if (!why) return { ok: false, error: '退出必须写理由（判据失效 / 场景已不存在 / 证据不足等）' };
  const list = loadWatchlist(file);
  const item = list.items.find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '没有这一条' };
  if (item.status === 'retired') return { ok: false, error: '已退出；要改理由先 reopen' };
  if (item.escalatedManualId) {
    try {
      const { removeManual } = await import('./library-followups.mjs');
      await removeManual(item.escalatedManualId, { file: manualFile });
    } catch { /* 撤不掉不影响退出本身 */ }
  }
  const rd = Number(reviewDays) > 0 ? Math.min(365, Math.floor(Number(reviewDays))) : DEFAULT_REVIEW_DAYS;
  item.status = 'retired';
  item.verdictAt = null;
  item.note = `[不-action] ${why}`;
  item.nonAction = { reason: why, at: now, reviewAt: now + rd * 86400000 };
  item.escalatedAt = null;
  item.escalatedManualId = null;
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item } : { ok: false, error: '台账写入失败' };
}

/** 结论推翻，回到观察中（保留上一次备注；已转待跟进的撤销，到期后会重新转）。 */
export async function reopen(id, { now = Date.now(), file = WATCH_FILE } = {}) {
  const list = loadWatchlist(file);
  const item = list.items.find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '没有这一条' };
  item.status = 'observing';
  item.verdictAt = null;
  item.escalatedAt = null;
  item.escalatedManualId = null;
  // 退出理由随退出状态走；回到观察中后不能留着一个过期复审日把新观察误判 stale。
  delete item.nonAction;
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item } : { ok: false, error: '台账写入失败' };
}

/**
 * 合法续期（2026-12-13 老大令「证据不够的留着接着看，给它续期」）：
 * 证据不足不能判 passed/failed，但到期项不能一直挂红——推后复查日、退出待跟进，
 * 到新到期日再由 escalate 重新升级。不伪造结论、不删条目、不动判据。
 */
export async function extendDue(id, days, { now = Date.now(), file = WATCH_FILE, manualFile, note = '' } = {}) {
  const list = loadWatchlist(file);
  const item = list.items.find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '没有这一条' };
  if (item.status !== 'observing') return { ok: false, error: `状态是 ${item.status}，不是观察中，不能续期` };
  const d = Number(days) > 0 ? Math.min(365, Math.floor(Number(days))) : 7;
  const oldDue = item.dueAt;
  item.dueAt = now + d * 86400000;
  // 复查日推后：从待跟进账撤掉，避免复查日前一直占着红位；到期后 escalate 会重新升级。
  if (item.escalatedManualId) {
    try {
      const { removeManual } = await import('./library-followups.mjs');
      await removeManual(item.escalatedManualId, { file: manualFile });
    } catch { /* 撤不掉不影响续期本身 */ }
    item.escalatedManualId = null;
  }
  item.escalatedAt = null;
  if (note) {
    const stamp = new Date(now).toISOString().slice(0, 10);
    const add = `${stamp} 续期 ${d} 天：${clean(note, 180)}`;
    item.note = clean(item.note ? `${item.note}；${add}` : add, 300);
  }
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true, item, oldDue, newDue: item.dueAt, days: d } : { ok: false, error: '台账写入失败' };
}

export async function removeItem(id, { now = Date.now(), file = WATCH_FILE, manualFile } = {}) {
  const list = loadWatchlist(file);
  const target = list.items.find((i) => String(i.id) === String(id));
  const before = list.items.length;
  list.items = list.items.filter((i) => String(i.id) !== String(id));
  if (list.items.length === before) return { ok: false, error: '没有这一条' };
  if (target?.escalatedManualId) {
    try {
      const { removeManual } = await import('./library-followups.mjs');
      await removeManual(target.escalatedManualId, { file: manualFile });
    } catch { /* 撤不掉不影响删除 */ }
  }
  list.updatedAt = new Date(now).toISOString();
  return save(list, file) ? { ok: true } : { ok: false, error: '台账写入失败' };
}

/**
 * 到期 → 自动转入「待跟进」（2026-11-17 老大要的：时间到了就把这种需要等的
 * 有价值的任务放进待推进）。幂等：每条只转一次；结论落定/删除时自动撤销。
 */
export async function escalateDueItems({ now = Date.now(), file = WATCH_FILE, manualFile } = {}) {
  const list = loadWatchlist(file);
  const due = list.items.filter((i) => i.status === 'observing' && Number(i.dueAt) > 0 && now > Number(i.dueAt) && !i.escalatedAt);
  if (!due.length) return { ok: true, escalated: [] };
  const { addManual } = await import('./library-followups.mjs');
  const escalated = [];
  for (const i of due) {
    const r = await addManual({
      project: i.project,
      title: `监察组到期复查：${i.title}`,
      now,
      file: manualFile,
      forceStale: true,
      watchId: i.id,
    });
    if (r.ok) {
      i.escalatedAt = now;
      i.escalatedManualId = r.item.id;
      escalated.push(i.id);
    }
  }
  if (escalated.length) save(list, file);
  return { ok: true, escalated };
}

/** 给控制台的只读快照：算到期与剩余天数，排序「到期该复查 → 异常 → 观察中 → 已通过」。 */
export function buildWatchlist({ now = Date.now(), file = WATCH_FILE } = {}) {
  const list = loadWatchlist(file);
  const items = list.items.map((i) => {
    const dueAt = Number(i.dueAt) || 0;
    const overdue = i.status === 'observing' && dueAt > 0 && now > dueAt;
    const cl = classifyItem(i, now);
    return {
      ...i,
      overdue,
      // 僵死标记与 CLI stale 同源（audit-check-inventory.classifyItem），面板和命令不给两套口径。
      stale: cl.stale,
      staleReasons: cl.reasons,
      owner: cl.owner,
      dueInDays: dueAt > 0 ? Math.round(((dueAt - now) / 86400000) * 10) / 10 : null,
      // 指标实时算（只读状态文件）；算不出来就是 null，面板显示「—」，绝不编数。
      // collect 里的指标型也照算：实时值与历史快照同源，不给两套口径。
      measureLive: (() => {
        const c = i.collect ? normalizeCollect(i.collect) : null;
        const spec = c && MEASURE_SOURCES.includes(c.source) ? c : i.measure ? normalizeMeasure(i.measure) : null;
        return spec ? computeMeasure(spec, now) : null;
      })(),
    };
  });
  const rank = (i) => (i.overdue ? 0 : i.status === 'failed' ? 1 : i.status === 'observing' ? 2 : i.status === 'retired' ? 4 : 3);
  items.sort((a, b) => rank(a) - rank(b) || (Number(a.dueAt) || 0) - (Number(b.dueAt) || 0));
  const passed = items.filter((i) => i.status === 'passed').length;
  const failed = items.filter((i) => i.status === 'failed').length;
  const retired = items.filter((i) => i.status === 'retired').length;
  const judged = passed + failed;
  // 按项目汇总：哪类改动经常翻车（对应 DORA 的 change failure rate 思路，只做本地聚合）
  const byProject = {};
  for (const i of items) {
    if (i.status !== 'passed' && i.status !== 'failed') continue;
    const key = i.project || '未归项目';
    if (!byProject[key]) byProject[key] = { passed: 0, failed: 0 };
    byProject[key][i.status] += 1;
  }
  const summary = {
    observing: items.filter((i) => i.status === 'observing').length,
    overdue: items.filter((i) => i.overdue).length,
    stale: items.filter((i) => i.stale).length,
    passed,
    failed,
    retired,
    // passRate 不把 documented non-action 算成通过（否则退出越多率越好看，假绿）。
    judged,
    passRate: judged ? Math.round((passed / judged) * 1000) / 10 : null,
    byProject,
    total: items.length,
  };
  return { ok: true, generatedAt: new Date(now).toISOString(), summary, items };
}

/**
 * 只读僵死体检：复用 audit-check-inventory 的分类口径（单一真源），给控制台/命令行看候选。
 * 只出建议清单，不自动改状态、不自动删（季度删除预算只是上限提示）。
 */
export function staleAudit({ now = Date.now(), file = WATCH_FILE } = {}) {
  const list = loadWatchlist(file);
  const items = list.items.map((i) => classifyItem(i, now));
  const stale = items.filter((i) => i.stale);
  const budget = Math.max(1, Math.floor((items.length * 10) / 100));
  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    total: items.length,
    stale,
    budget,
    suggestion: stale.length
      ? `候选 ${stale.length} 条；季度退出预算 ≤${budget} 条。逐条带理由走 retire，不自动删。`
      : '无僵死候选。',
  };
}

// ── CLI ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--([^=]+)=?(.*)$/.exec(a);
    if (!m) {
      out._.push(a);
      continue;
    }
    // 11-22 修：带空格的 --reason "多 字 说明" 之前被按空格切开，
    // --reason 只剩 "true"，其余词进了 _，结论被写成「[不-action] true」。
    // 值用空格分隔时必须把后续非 -- 开头的词拼回来。
    let v = m[2];
    if (v === '') {
      const parts = [];
      while (i + 1 < argv.length && !/^--[^=]/.test(argv[i + 1])) parts.push(argv[++i]);
      v = parts.length ? parts.join(' ') : true;
    }
    out[m[1]] = v;
  }
  return out;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  let r;
  if (!cmd || cmd === 'list') {
    const snap = buildWatchlist();
    console.log(`监察组：观察中 ${snap.summary.observing} · 到期 ${snap.summary.overdue} · 僵死候选 ${snap.summary.stale} · 通过 ${snap.summary.passed} · 异常 ${snap.summary.failed} · 已退出 ${snap.summary.retired}`);
    for (const i of snap.items) {
      const due = i.status === 'observing' ? (i.overdue ? '已到期' : `还剩 ${i.dueInDays} 天`) : i.status;
      const mm = i.measureLive
        ? `  数据：${i.measureLive.source}${i.measureLive.match ? '(' + i.measureLive.match + ')' : ''} 近${i.measureLive.windowHours}h=${i.measureLive.value ?? '—'}` +
          (i.measureLive.samples !== null && i.measureLive.samples !== undefined ? `（样本 ${i.measureLive.samples}）` : '') +
          (i.measureLive.baseline !== null && i.measureLive.baseline !== undefined ? `（基线 ${i.measureLive.baseline}${i.measureLive.deltaPct !== null ? '，' + (i.measureLive.deltaPct >= 0 ? '+' : '') + i.measureLive.deltaPct + '%' : ''}）` : '') +
          (i.measureLive.target !== null ? ` / 目标 ${i.measureLive.op}${i.measureLive.target}${i.measureLive.met ? ' 达标' : ' 未达标'}` : '') +
          (i.measureLive.stale ? `！快照过期（${i.measureLive.snapshotAgeSec}s，桥接可能没在跑）` : '') +
          (i.measureLive.tooThin ? `！证据不足（<${i.measureLive.minSamples}）` : '')
        : '';
      console.log(`  ${i.id}  [${i.status}${i.overdue ? '·到期' : ''}${i.stale ? '·僵死' : ''}｜${due}]  ${i.project ? i.project + '·' : ''}${i.title}${i.criteria ? '  判据：' + i.criteria : ''}${mm}${i.stale ? '  僵死原因：' + i.staleReasons.join('；') : ''}${i.note ? '  备注：' + i.note : ''}`);
    }
    return;
  }
  if (cmd === 'add') {
    // 落点用 --target-card/--target-section/--target-field，避免和指标阈值 --target 重名。
    const collectSource = typeof args['collect-source'] === 'string' ? args['collect-source']
      : typeof args.collect === 'string' ? args.collect : '';
    r = addItem({
      title: args._.join(' '),
      project: args.project,
      days: args.days,
      criteria: args.criteria,
      source: args.source,
      note: args.note,
      dueAt: args['due-at'],
      measure: args.metric ? { source: args.metric, match: args.match, windowHours: args.window, target: args.target, op: args.op } : undefined,
      collect: collectSource ? {
        source: collectSource,
        path: args['collect-path'],
        pattern: args['collect-pattern'],
        patterns: args['collect-patterns'],
        mode: args['collect-mode'],
        numberPattern: args['collect-regex'],
        field: args['collect-field'],
        jsonPath: args['collect-json'],
        match: args.match,
        windowHours: args.window,
        target: args.target,
        op: args.op,
        minSamples: args['min-samples'],
        enoughWhen: args['enough-when'],
        days: args['collect-days'],
      } : undefined,
      target: args['target-card'] ? { card: args['target-card'], section: args['target-section'], field: args['target-field'] } : undefined,
    });
  } else if (cmd === 'review') {
    const rv = reviewWatchlist();
    if (args.json) {
      console.log(JSON.stringify(rv, null, 1));
      return;
    }
    const s = rv.summary;
    console.log(`监察组复查：观察中 ${s.observing} · 可推进 ${s.ready} · 未达标 ${s['not-yet']} · 证据不足 ${s.thin} · 未采到数 ${s['no-data']} · 没配采集 ${s['no-spec']} · 已到期 ${s.overdue}`);
    const groups = [
      ['ready', '▶ 数据已够，可直接推进'],
      ['not-yet', '… 采到了但没达标'],
      ['thin', '… 证据不足，继续观察'],
      ['no-data', '· 配了采集但还没快照'],
      ['no-spec', '! 没配采集计划（判据只有散文）'],
    ];
    for (const [st, title] of groups) {
      const bucket = rv.items.filter((i) => i.state === st);
      if (!bucket.length) continue;
      console.log(`\n${title}（${bucket.length}）`);
      for (const i of bucket) {
        const due = i.overdue ? ' [已到期]' : i.dueInDays !== null ? ` (还剩 ${i.dueInDays} 天)` : '';
        console.log(`  ${i.id} ${i.project ? i.project + '·' : ''}${i.title}${due}`);
        console.log(`    → ${i.action}`);
        if (i.suggestPaths?.length) console.log(`    可疑采集源：${i.suggestPaths.join(' / ')}`);
      }
    }
    return;
  } else if (cmd === 'collect') {
    r = collectDueItems();
  } else if (cmd === 'spec') {
    const collectSource = typeof args['collect-source'] === 'string' ? args['collect-source']
      : typeof args.collect === 'string' ? args.collect : '';
    r = setSpec(args._[0], {
      clear: !!args.clear,
      criteria: args.criteria,
      collect: collectSource ? {
        source: collectSource,
        path: args['collect-path'],
        pattern: args['collect-pattern'],
        patterns: args['collect-patterns'],
        mode: args['collect-mode'],
        numberPattern: args['collect-regex'],
        field: args['collect-field'],
        jsonPath: args['collect-json'],
        match: args.match,
        windowHours: args.window,
        target: args.target,
        op: args.op,
        minSamples: args['min-samples'],
        enoughWhen: args['enough-when'],
        days: args['collect-days'],
      } : undefined,
      target: args['target-card'] ? { card: args['target-card'], section: args['target-section'], field: args['target-field'] } : undefined,
    });
  } else if (cmd === 'verdict') {
    r = await setVerdict(args._[0], args._[1], args.note);
  } else if (cmd === 'extend') {
    r = await extendDue(args._[0], args.days ?? args._[1], { note: args.note });
  } else if (cmd === 'retire') {
    r = await retireItem(args._[0], args.reason, { reviewDays: args['review-days'] });
  } else if (cmd === 'stale') {
    const snap = staleAudit();
    console.log(`监察组僵死体检：${snap.total} 条 · 候选 ${snap.stale.length} 条 · 季度退出预算 ≤${snap.budget} 条`);
    for (const i of snap.stale) console.log(`  ${i.id} [${i.status}] ${i.title}：${i.reasons.join('；')}`);
    console.log(`→ ${snap.suggestion}`);
    return;
  } else if (cmd === 'reopen') {
    r = await reopen(args._[0]);
  } else if (cmd === 'remove') {
    r = await removeItem(args._[0]);
  } else if (cmd === 'escalate') {
    r = await escalateDueItems();
  } else {
    console.error('用法：node scripts/watchlist.mjs list|review|collect|add|spec|verdict|extend|retire|stale|reopen|remove|escalate ...');
    process.exitCode = 2;
    return;
  }
  if (!r.ok) {
    console.error(`失败：${r.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(r, null, 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
