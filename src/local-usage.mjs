/**
 * 本地账本昨日用量（2026-12-05）
 *
 * 为什么存在：用户要「用更低频的探针知道上一天到底都用了多少积分」。查证结论——
 * 除浣熊有官方账单 bills 接口（已在 raccoon-usage.mjs 精确读消耗/赠送）外，
 * MiniMax / 天翼 / Trae / Qoder / 灵犀 都没有可用的官方用量 API（只有网页控制台，
 * 或需官方 API Key，而本机走的是登录 cookie + 第三方中转，无对应凭证）。
 * 外部文章里的 api.trae.cn/v1/account/quota、api.qoder.ai/v1/credits/balance 均为示例，
 * 真实性存疑，不接。
 *
 * 正解：本桥每次真实推理都已把 token 事件写进 state/token-usage.jsonl（k=base/turn）。
 * 直接按北京时间聚合昨日的 calls / tokens —— 零探针、不打扰任何厂家、不消耗额度，
 * 且是「真实发生过的调用」而非余额差估算。注意账本记的是 token 次数，不是积分，
 * 展示时必须标清来源，绝不冒充官方积分消耗。
 *
 * 纯函数 + 只读，不写任何文件，不需要重启桥接即可被脚本调用。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 北京时间 YYYY-MM-DD（Asia/Shanghai），与账单口径一致。 */
export function bjDay(d) {
  return new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

/**
 * 2026-12-25：同上但要快。中国自 1992 年起不再实行夏令时，北京时间恒为 UTC+8，
 * 所以「加 8 小时取 UTC 日期」与 toLocaleDateString 完全等价，但后者每次要走 Intl
 * 时区格式化——实测 24062 行账本逐行调用要 1366ms，这是 /api/daily-brief 三秒里最大的一块。
 * 等价性由 scripts/test-local-usage-cache.mjs 逐小时抽样锁住（2024-01-01 ~ 2027-12-31）。
 * @param {number} t 毫秒时间戳
 * @returns {string} YYYY-MM-DD（北京时间）
 */
export function fastBjDay(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + 8 * 3600_000).toISOString().slice(0, 10);
}

const COUNT_KINDS = new Set(['base', 'turn']); // evict 是缓存淘汰，不含新调用
const tokensOf = (b = {}) =>
  (Number(b.cacheMiss) || 0) + (Number(b.cacheHit) || 0) +
  (Number(b.cacheWrite) || 0) + (Number(b.output) || 0) + (Number(b.reasoning) || 0);

/**
 * 一条事件记进「按天分桶」的表。aggregateDay 与 readDayUsage 共用这一处，
 * 免得同一套判据（要不要算、归到哪天、归哪个 provider）写两遍走样。
 * @param {Map<string, {[provider:string]:{calls:number,tokens:number}}>} byDay 分桶表（原地修改）
 * @param {object} o 一条账本事件
 * @returns {boolean} 是否被计入（坏项、无时间戳、非 base/turn 都是 false）
 */
function accumulate(byDay, o) {
  if (!o || typeof o !== 'object') return false;
  const t = Number(o.t || 0);
  if (!t) return false;
  const d = fastBjDay(t);
  if (!d) return false;
  if (!COUNT_KINDS.has(String(o.k || ''))) return false;
  const provider = String(o.provider || '(unknown)');
  const perDay = byDay.get(d) || {};
  const cur = perDay[provider] || { calls: 0, tokens: 0 };
  cur.calls += 1;
  cur.tokens += tokensOf(o.b);
  perDay[provider] = cur;
  byDay.set(d, perDay);
  return true;
}

/** 把分桶表里某天的结果展开成老口径（provider 字段 + scanned）。 */
function dayOf(byDay, day, scanned) {
  const agg = byDay.get(day);
  return agg ? { ...agg, scanned } : { scanned };
}

/**
 * 从已解析的事件数组聚合某天各 provider 的调用。
 * @param {Array} events 可含 null / 坏项，坏的跳过
 * @param {string} day 北京时间 YYYY-MM-DD
 * @returns {{[provider:string]:{calls:number,tokens:number}, scanned:number}}
 */
export function aggregateDay(events, day) {
  const byDay = new Map();
  let scanned = 0;
  for (const o of Array.isArray(events) ? events : []) {
    if (!o || typeof o !== 'object') continue;
    scanned++;
    accumulate(byDay, o);
  }
  return dayOf(byDay, day, scanned);
}

/**
 * 文件级缓存：账本只增不减（现在 6.8 MB / 2.4 万行，每秒都可能追加），
 * 但控制台同一个面板会反复问「昨日用量」。解析一次按天分桶，文件没变就直接查表。
 * 失效判据只用 size + mtimeMs：账本是 append-only，任一变化都会改这两个值。
 * 缓存值很小（每天每 provider 两个数），不会随账本增长而占内存。
 */
const _fileCache = new Map(); // file -> { stamp, byDay: Map<day, {provider:{calls,tokens}}>, scanned }

/** 从 jsonl 文件读某天用量；坏行跳过、缺文件降级成空。 */
export function readDayUsage(file, day, fsys = fs) {
  let stamp = null;
  try {
    const st = fsys.statSync(file);
    // 用 mtimeMs 原值，不做取整：账本每秒都可能追加，取整会把「同一毫秒内的两次写入」看成没变
    stamp = `${st.size}:${st.mtimeMs}`;
  } catch { return { scanned: 0 }; }
  const hit = _fileCache.get(file);
  if (hit && hit.stamp === stamp) return dayOf(hit.byDay, day, hit.scanned);
  let text;
  try { text = fsys.readFileSync(file, 'utf8'); } catch { return { scanned: 0 }; }
  const byDay = new Map();
  let scanned = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o = null;
    try { o = JSON.parse(line); } catch { continue; } // 坏行跳过
    if (!o || typeof o !== 'object') continue;
    scanned += 1; // 与原 aggregateDay 口径一致：有效对象都算「扫过」，不看是否属于当天
    accumulate(byDay, o);
  }
  _fileCache.set(file, { stamp, byDay, scanned });
  // 只留最近 3 个文件，避免长跑进程里按天累积（同一台机只会有一个账本文件）
  if (_fileCache.size > 3) {
    for (const k of _fileCache.keys()) {
      if (k === file) continue;
      _fileCache.delete(k);
      if (_fileCache.size <= 3) break;
    }
  }
  return dayOf(byDay, day, scanned);
}

/** 测试用：清空文件缓存，模拟「进程刚起来」。 */
export function __clearDayUsageCache() {
  _fileCache.clear();
}

/** provider → 余额表平台名；无对应平台（如 zhipu 无独立余额行）返回 null。 */
export function providerToPlatform(p) {
  const s = String(p || '');
  const map = {
    raccoon: '浣熊',
    qoder: 'Qoder', 'qoder-vision': 'Qoder',
    'wps-lingxi': '灵犀',
    teleagent: '天翼',
    officeace: '果办', 'officeace-vision': '果办',
    router: 'loomy', 'router-vision': 'loomy',
    modelscope: '魔塔', 'modelscope-vision': '魔塔',
    dumate: 'dumate',
  };
  if (map[s]) return map[s];
  // *-vision 变体归到主 provider
  if (/-vision$/.test(s)) return map[s.replace(/-vision$/, '')] || null;
  return null;
}

/**
 * 把本地账本昨日用量合并进表格行。浣熊有官方账单，跳过（不覆盖精确值）。
 * 同一平台多 provider（如 qoder + qoder-vision）累加 calls/tokens。
 * 某平台无对应 provider 则行上不写 localCalls（前端显示「—」，绝不伪造）。
 */
export function mergeLocalUsage(rows, agg) {
  const byPlatform = new Map();
  for (const [provider, v] of Object.entries(agg || {})) {
    if (provider === 'scanned' || !v || typeof v !== 'object') continue;
    const platform = providerToPlatform(provider);
    if (!platform) continue;
    const cur = byPlatform.get(platform) || { calls: 0, tokens: 0 };
    cur.calls += v.calls || 0;
    cur.tokens += v.tokens || 0;
    byPlatform.set(platform, cur);
  }
  // 一个平台可能有多行账号（天翼 152/192/user_3/138），而账本只记平台级、不记账号级。
  // 若给每行都写相同数字会造成「每个号都调了 N 次」的重复计数错觉——只落合计行（没有则第一行）。
  for (const [platform, v] of byPlatform) {
    if (/浣熊/i.test(platform)) continue; // 浣熊走官方账单，本地 token 数不覆盖
    const same = (rows || []).filter((r) => String(r.platform || '') === platform);
    if (!same.length) continue;
    const target = same.find((r) => String(r.account || '') === '合计') || same[0];
    target.localCalls = v.calls;
    target.localTokens = v.tokens;
    target.localSource = '本地记账';
  }
  return rows;
}
