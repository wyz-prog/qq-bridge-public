/**
 * 跨平台统一账本口径（QQ 群 / QQ 私聊 / B站 / 其他 → 一个总额）。
 *
 * 为什么需要它：`group-budget.js` 只认 `group:` 前缀，是刻意为「群聊预算」写的；
 * 一旦要让 B站 侧的消耗也受同一份预算约束，就必须有一个**按场域分类**的汇总层，
 * 否则每个新平台都要再写一遍扫描+计价，还会出现「页面显示没超、闸门说超了」的互相打脸。
 *
 * 三条继承自 group-budget 的硬规则（改动前必读）：
 *
 * 1. **只统计 `turn` 行，绝不累加 `base` 行。** `base` 是累计快照，同一会话每次启动都会
 *    再追加一条、值越写越大；两者相加会把花费重复计入（实测高估约 8 倍）。
 * 2. **按北京时间自然日切分**，不用 UTC、不用 24 小时滚动窗口。
 * 3. **每行按它自己的时间点取价**（峰谷分时价差 2 倍），不能拿当前时刻的价折算全天。
 *
 * 本模块**只读账本、只产出数字与文案**，不改任何闸门、不写状态文件。
 * 是否据此拦截由上层决定——读不到账本一律返回 ok:false 而不是抛错，
 * 上层按「宁可漏拦，不可误杀」处理。
 */
import fs from 'node:fs';
import { priceUsage, DEFAULT_PRICE_TABLE, ZERO_BUCKETS } from '../model-prices.js';
import { venueOf } from '../bridge-pure-utils-misc.js';
import { beijingDayStartMs, beijingDayKey } from '../group-budget.js';

/** 对外口径的四个 scope（对应用户能理解的「QQ / B站 / 其他 / 总额」）。 */
export const SCOPE_KEYS = Object.freeze(['qq', 'bili', 'other', 'total']);
export const SCOPE_LABELS = Object.freeze({ qq: 'QQ', bili: 'B站', other: '其他', total: '总额' });

/** 细分 scope：用于控制台拆开看群聊和私聊，不参与上限判定。 */
export const DETAIL_KEYS = Object.freeze(['qq-group', 'qq-private', 'bili', 'other']);

/**
 * 会话 key → 细分场域。
 *
 * 约定（新增平台时只改这里）：
 *   group:<群号>     → qq-group
 *   private:<QQ号>   → qq-private
 *   bili:<任意标识>  → bili
 *   其余（internal:黑话学习、未归属会话）→ other
 */
export function detailScopeOfKey(key) {
  const s = String(key ?? '');
  const v = venueOf(s);
  if (v.isGroup) return 'qq-group';
  if (v.isPrivate) return 'qq-private';
  if (s.startsWith('bili:')) return 'bili';
  return 'other';
}

/** 细分场域 → 对外口径（群和私聊都并入 qq）。 */
export function scopeOfDetail(detail) {
  if (detail === 'qq-group' || detail === 'qq-private') return 'qq';
  if (detail === 'bili') return 'bili';
  return 'other';
}

/** 会话 key → 对外口径。 */
export function scopeOfKey(key) {
  return scopeOfDetail(detailScopeOfKey(key));
}

function emptyBucketStats() {
  return { yuan: 0, turns: 0, buckets: { ...ZERO_BUCKETS } };
}

function round4(n) {
  return Math.round(Number(n || 0) * 10000) / 10000;
}

/**
 * 单遍扫描用量账本，按场域汇总「今日」花费。
 *
 * @param {object} opts
 * @param {string} opts.file        用量账本路径（jsonl，一行一条 JSON）
 * @param {number} [opts.now]       统计基准时刻
 * @param {string} [opts.model]     缺省模型（账本行自带的 model 优先）
 * @param {object} [opts.table]     价目表
 * @returns {{ok:boolean, day:string, details:object, scopes:object, totalYuan:number,
 *            turns:number, estimated:boolean, empty?:boolean, error?:string}}
 */
export function summarizeByScope({ file, now = Date.now(), model = 'deepseek-flash', table = DEFAULT_PRICE_TABLE } = {}) {
  const dayStart = beijingDayStartMs(now);
  const day = beijingDayKey(now);

  const details = Object.create(null);
  for (const k of DETAIL_KEYS) details[k] = emptyBucketStats();
  let turns = 0;
  let estimated = false;

  const emptyResult = () => {
    const scopes = Object.create(null);
    for (const s of ['qq', 'bili', 'other']) scopes[s] = { ...emptyBucketStats() };
    scopes.total = { ...emptyBucketStats() };
    return { ok: true, day, details, scopes, totalYuan: 0, turns: 0, estimated: false, empty: true };
  };

  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyResult();
    return {
      ok: false,
      day,
      details,
      scopes: {},
      totalYuan: 0,
      turns: 0,
      estimated: false,
      error: `读取用量账本失败：${error?.message ?? error}`
    };
  }

  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 123 /* { */) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    // 规则 1：只认逐轮明细行。base 是累计快照，混进来会重复计费。
    if (row?.k !== 'turn') continue;
    const t = Number(row.t);
    if (!Number.isFinite(t)) continue;
    // 早于今日 0 点的行跳过（**不是 break**）。
    // group-budget 那边用的是 break（赌账本严格按时间递增），这里刻意不赌：
    // 并发写入、时钟回拨、手动合并账本都会让某几行时序错位，一旦 break 就会
    // **静默漏掉后面的今日行**——账目少算比多算危险得多（闸门会放行超支）。
    // 代价是整份账本全扫，20000 行约 15–25ms，可接受。
    if (t < dayStart) continue;

    const bucket = row.b;
    if (!bucket || typeof bucket !== 'object') continue;

    const detailKey = detailScopeOfKey(row.key);
    const stat = details[detailKey];
    for (const k of Object.keys(ZERO_BUCKETS)) {
      const v = Number(bucket[k]);
      if (Number.isFinite(v) && v > 0) stat.buckets[k] += v;
    }
    // 规则 3：按该行自己的时刻计价。
    const priced = priceUsage(bucket, { model: row.model || model, at: t, table });
    stat.yuan += priced?.cost?.total ?? 0;
    estimated = estimated || Boolean(priced?.rates?.estimated);
    stat.turns += 1;
    turns += 1;
  }

  // 极旧账本可能只剩累计快照、没有逐轮行：按已聚合的桶估一次，至少不是 0（并标记 estimated）。
  if (turns === 0) {
    for (const k of DETAIL_KEYS) {
      const stat = details[k];
      if (stat.turns === 0 && Object.values(stat.buckets).some((v) => v > 0)) {
        const priced = priceUsage(stat.buckets, { model, at: now, table });
        stat.yuan = priced?.cost?.total ?? 0;
        estimated = true;
      }
    }
  }

  for (const k of DETAIL_KEYS) details[k].yuan = round4(details[k].yuan);

  // 对外口径：qq = 群 + 私聊；total = qq + bili + other。
  const scopes = Object.create(null);
  for (const s of ['qq', 'bili', 'other']) {
    scopes[s] = { yuan: 0, turns: 0, buckets: { ...ZERO_BUCKETS } };
  }
  for (const k of DETAIL_KEYS) {
    const target = scopes[scopeOfDetail(k)];
    const src = details[k];
    target.yuan += src.yuan;
    target.turns += src.turns;
    for (const b of Object.keys(ZERO_BUCKETS)) target.buckets[b] += src.buckets[b];
  }
  const total = { yuan: 0, turns: 0, buckets: { ...ZERO_BUCKETS } };
  for (const s of ['qq', 'bili', 'other']) {
    total.yuan += scopes[s].yuan;
    total.turns += scopes[s].turns;
    for (const b of Object.keys(ZERO_BUCKETS)) total.buckets[b] += scopes[s].buckets[b];
  }
  for (const s of ['qq', 'bili', 'other']) scopes[s].yuan = round4(scopes[s].yuan);
  total.yuan = round4(total.yuan);
  scopes.total = total;

  return { ok: true, day, details, scopes, totalYuan: total.yuan, turns, estimated };
}

/**
 * 按上限判定各 scope 是否超支。
 *
 * limits 单位是元，未设（null/undefined/<=0）表示「该 scope 不单独设限」，
 * 只受 `total` 约束——这正是「合一本账」的语义：可以只卡总额，也可以给 B站 单独兜一层。
 *
 * @param {object} opts
 * @param {object} opts.summary   summarizeByScope 的返回
 * @param {object} [opts.limits]  { qq?: number, bili?: number, other?: number, total?: number }
 * @returns {{ok:boolean, rows:Array, exceeded:Array, worstRatio:number}}
 */
export function evaluateScopes({ summary, limits = {} } = {}) {
  const rows = [];
  if (!summary?.ok) return { ok: false, rows, exceeded: [], worstRatio: 0 };

  for (const scope of SCOPE_KEYS) {
    const used = Number(summary.scopes?.[scope]?.yuan ?? 0);
    const raw = Number(limits?.[scope]);
    const limit = Number.isFinite(raw) && raw > 0 ? raw : null;
    const ratio = limit ? used / limit : null;
    rows.push({ scope, label: SCOPE_LABELS[scope], usedYuan: round4(used), limitYuan: limit, ratio });
  }

  const exceeded = rows.filter((r) => r.ratio !== null && r.ratio >= 1);
  const worstRatio = rows.reduce((m, r) => (r.ratio === null ? m : Math.max(m, r.ratio)), 0);
  return { ok: true, rows, exceeded, worstRatio };
}

/** 一行式摘要，用于控制台/日志。例：QQ ¥1.20/¥6｜B站 ¥0.30/¥2｜总额 ¥1.50/¥8（62%） */
export function describeScopes(evaluation, { separator = '｜' } = {}) {
  if (!evaluation?.ok) return '用量统计不可用';
  return evaluation.rows
    .map((r) => {
      const pct = r.ratio === null ? '' : `（${Math.round(r.ratio * 100)}%）`;
      return r.limitYuan
        ? `${r.label} ¥${r.usedYuan.toFixed(2)}/¥${r.limitYuan}${pct}`
        : `${r.label} ¥${r.usedYuan.toFixed(2)}`;
    })
    .join(separator);
}

/**
 * 是否应当因额度而静默。只对 `total` 或指定 scope 生效。
 *
 * 语义与现有 group-budget 的 stop 档保持一致：返回 null 表示放行，
 * 返回对象表示「超了，理由是这个」。文案由上层按场域自行组织（群/私聊/B站 口吻不同）。
 */
export function blockedByBudget(evaluation, { scope = 'total' } = {}) {
  if (!evaluation?.ok) return null;
  const hit = evaluation.exceeded.find((r) => r.scope === scope);
  if (!hit) return null;
  return { scope: hit.scope, usedYuan: hit.usedYuan, limitYuan: hit.limitYuan, ratio: hit.ratio };
}
