// 她的需求账 + 意愿骰子（2026-12-08）
//
// 为什么不再用「评分过阈就做」：
//   本库 20261122-worth-block-followup 用 1951 条真实影子数据验证过——
//   把放行权交给评分器（gate）会砍掉 90% 人味，replace 则数量对但会说错话；
//   最后定下来的成熟做法是「骰子说了算，评分器只给否决权」。
//   这里照抄这个模式：需求曲线给「想不想」，骰子给「今天说不说」，否决权保安全，
//   模型只负责「说什么/做什么」。三件事分开，才不会又变成我们替她定频率。
//
// 另两条社区依据：
//   · Sims / Needs-Based AI：需求按非线性曲线随时间涨，低于临界才急；要有 inertia/cooldown，
//     否则会在两个动作间每帧抖动。
//   · BDI：愿望要筛成「意图」，意图驱动连续行为；每轮重新想一次 = 三分钟热度。
//
// 铁律：
//   1. 需求账只记她自己的状态，不写审计、不外发。
//   2. shadow 模式只记账，绝不改变行为（攒样本期）。
//   3. 骰子用 at 做种子：同一时刻可复算，日志能复盘，不靠 Math.random。
//   4. 没有数据源的需求不许编（例如「想被看见」暂不建，等有真实互动源再说）。
import fs from 'node:fs';
import path from 'node:path';
import { clampNumLoose as clampNum, absPathJoin as absPath } from '../shared-utils.js';

export const NEEDS_DEFAULTS = Object.freeze({
  enabled: true,
  shadow: true,                 // 默认影子：只记账，不改行为
  file: 'state/autonomous/needs.json',
  intentionFile: 'state/autonomous/intention.json',
  shadowFile: 'state/autonomous/desire-shadow.jsonl',
  // 需求涨到满所需小时数（越大越迟钝）。social=想说话，curiosity=想做点事，rest=想歇
  socialHours: 24,
  curiosityHours: 16,
  restHours: 14,
  // 夜间困得更快：不是「禁言」，是她的作息——睡觉时段 rest 涨得比白天快。
  nightRestBoost: 2.2,
  // 被满足后回落到多少
  satisfyTo: 0.08,
  // 骰子：p = base + gain * maxNeed^2（平方 = 低于临界不敏感，和 Sims 的非线性响应同理）
  baseChance: 0.15,
  gain: 0.6,
  // 否决（只保留安全阀，不再用钟点禁言）
  nightFrom: 23,
  nightTo: 7,
  minTalkGapMs: 600000,
  vetoAnger: 65,
  vetoIrritated: 70,
  shadowKeep: 2000
});



function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function resolveNeedsConfig(cfg = {}) {
  const raw = cfg?.autonomous?.needs;
  if (raw === false) return { ...NEEDS_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = NEEDS_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    shadow: r.shadow !== false,
    file: typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file,
    intentionFile: typeof r.intentionFile === 'string' && r.intentionFile.trim() ? r.intentionFile.trim() : d.intentionFile,
    shadowFile: typeof r.shadowFile === 'string' && r.shadowFile.trim() ? r.shadowFile.trim() : d.shadowFile,
    socialHours: clampNum(r.socialHours, d.socialHours, 1, 240),
    curiosityHours: clampNum(r.curiosityHours, d.curiosityHours, 1, 240),
    restHours: clampNum(r.restHours, d.restHours, 1, 240),
    nightRestBoost: clampNum(r.nightRestBoost, d.nightRestBoost, 1, 6),
    satisfyTo: clampNum(r.satisfyTo, d.satisfyTo, 0, 0.5),
    baseChance: clampNum(r.baseChance, d.baseChance, 0, 0.9),
    gain: clampNum(r.gain, d.gain, 0, 1),
    nightFrom: clampNum(r.nightFrom, d.nightFrom, 0, 23),
    nightTo: clampNum(r.nightTo, d.nightTo, 0, 23),
    minTalkGapMs: clampNum(r.minTalkGapMs, d.minTalkGapMs, 0, 86400000),
    vetoAnger: clampNum(r.vetoAnger, d.vetoAnger, 0, 100),
    vetoIrritated: clampNum(r.vetoIrritated, d.vetoIrritated, 0, 100),
    shadowKeep: clampNum(r.shadowKeep, d.shadowKeep, 50, 20000)
  };
}



// 确定性伪随机：同 at 必得同结果，日志可复算（与 pickTheme 的 seededUnit 同源）。
function seededUnit(at, salt = 0) {
  let h = (Number(at) ^ (0x9e3779b9 + salt)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function localDayOf(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 需求随时间增长：n + (1-n) * (1 - e^(-elapsed/tau))，越满涨得越慢（和 Sims 一致）。 */
export function growNeed(n, elapsedMs, fullHours, at = Date.now()) {
  const tau = Math.max(0.5, Number(fullHours) || 1) * 3600000;
  const e = Math.max(0, Number(elapsedMs) || 0);
  const cur = clamp01(n);
  if (e <= 0) return cur;
  // 深夜困得更快：休息需求的「困」本来就跟昼夜走，这里只对 rest 生效。
  const speed = 1 - Math.exp(-e / tau);
  return clamp01(cur + (1 - cur) * speed);
}

export function readNeeds({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  let obj = null;
  try { obj = JSON.parse(fsImpl.readFileSync(absPath(root, c.file), 'utf8')); } catch { obj = null; }
  const src = obj && typeof obj === 'object' ? obj : {};
  const needs = src.needs && typeof src.needs === 'object' ? src.needs : {};
  return {
    updatedAt: Number(src.updatedAt) || 0,
    needs: {
      social: clamp01(needs.social ?? 0.35),
      curiosity: clamp01(needs.curiosity ?? 0.35),
      rest: clamp01(needs.rest ?? 0.2)
    }
  };
}

/** 读需求 → 按经过时间涨 → 写回。失败不抛（需求账坏了不该让调度停）。 */
export function tickNeeds({ root = '', cfg = {}, at = Date.now(), emotions = null, effectiveFatigue = null, fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'disabled', needs: readNeeds({ root, cfg, fsImpl }).needs };
  const cur = readNeeds({ root, cfg, fsImpl });
  const base = cur.updatedAt || at;
  const elapsed = Math.max(0, at - base);
  // 「困」用她自己已有的疲惫系统：夜间按作息涨得快，再和真实 fatigue 取高的那个。
  // 这样深夜不想说话是她累，不是我们禁言。
  const hour = new Date(at).getHours();
  const restHours = inNightRange(hour, c.nightFrom, c.nightTo)
    ? Math.max(1, c.restHours / c.nightRestBoost)
    : c.restHours;
  const curveRest = growNeed(cur.needs.rest, elapsed, restHours, at);
  // 「困」用合成口径（主观 与 客观负荷取高），否则主观值被聊天压低时她会「明明很累却不想歇」。
  const eff = Number(effectiveFatigue);
  const subj = Number(emotions?.fatigue);
  const fatigue = Number.isFinite(eff) ? eff : subj;
  // 2026-12-10：困不等于废。原来直接按 fatigue/100 算，清醒半天累到 85 就成 0.85，
  // 一整天压过社交和好奇（实测她 26 次连歇、只动 3 次）。改成软映射：
  // 0 分 → 0.15，85 分 → 约 0.62，100 分 → 0.7——累，但还能挑一件事做。
  // 夜里「更困」仍由她自己的作息曲线（curveRest）负责，不由这里替她决定。
  const softRest = Number.isFinite(fatigue) ? 0.15 + 0.55 * clamp01(fatigue / 100) : null;
  const rest = softRest === null ? curveRest : Math.max(curveRest, softRest);
  const needs = {
    social: growNeed(cur.needs.social, elapsed, c.socialHours, at),
    curiosity: growNeed(cur.needs.curiosity, elapsed, c.curiosityHours, at),
    rest
  };
  try {
    const file = absPath(root, c.file);
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    fsImpl.writeFileSync(file, JSON.stringify({ updatedAt: at, needs }, null, 2), 'utf8');
  } catch { /* 写不了就只返回内存结果，不影响判定 */ }
  return { ok: true, needs, elapsed };
}

/** 满足一条需求：回落而不是归零（人不会刚聊完就一点不想聊）。 */
export function satisfyNeed({ root = '', cfg = {}, at = Date.now(), need = '', fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  const cur = readNeeds({ root, cfg, fsImpl });
  if (!['social', 'curiosity', 'rest'].includes(need)) return { ok: false, reason: 'bad-need' };
  cur.needs[need] = clamp01(c.satisfyTo);
  try {
    const file = absPath(root, c.file);
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    fsImpl.writeFileSync(file, JSON.stringify({ updatedAt: at, needs: cur.needs }, null, 2), 'utf8');
    return { ok: true, needs: cur.needs };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 60), needs: cur.needs };
  }
}

/** 哪条需求最急。返回 {name, value}。 */
export function topNeed(needs = {}) {
  let best = { name: 'curiosity', value: 0 };
  for (const name of ['social', 'curiosity', 'rest']) {
    const v = clamp01(needs[name]);
    if (v > best.value) best = { name, value: v };
  }
  return best;
}

const NEED_TEXT = Object.freeze({
  social: '有点想跟人说说话',
  curiosity: '有点想鼓捣点什么',
  rest: '有点累了，想安静'
});

export function needSummary(needs = {}) {
  const t = topNeed(needs);
  return `${NEED_TEXT[t.name] || '没什么特别想做的'}（${Math.round(t.value * 100)}%）`;
}

function inNightRange(hour, from, to) {
  const h = ((Number(hour) % 24) + 24) % 24;
  if (from === to) return false;
  return from > to ? (h >= from || h < to) : (h >= from && h < to);
}

/**
 * 摇一次骰子，并收集否决项。
 * @returns {{roll:number, chance:number, veto:string[], would:'talk'|'do'|'rest', need:{name,value}, why:string}}
 * 注意：would 只是「如果没有 veto 会怎样」，shadow 期不据此行动。
 */
export function rollDesire({
  at = Date.now(), needs = {}, emotions = null, lastTalkAt = 0, cfg = {}
} = {}) {
  const c = resolveNeedsConfig(cfg);
  const t = topNeed(needs);
  const chance = clamp01(c.baseChance + c.gain * t.value * t.value);
  const roll = seededUnit(at, 0x5eed);
  const hit = roll < chance;
  const veto = [];
  // 不再用钟点禁言：深夜由 rest 需求（含真实 fatigue）自己压过 social，她累就不想说。
  const anger = Number(emotions?.anger);
  const irritated = Number(emotions?.irritated);
  if (Number.isFinite(anger) && anger >= c.vetoAnger) veto.push('mood-anger');
  if (Number.isFinite(irritated) && irritated >= c.vetoIrritated) veto.push('mood-irritated');
  const sinceTalk = Number(lastTalkAt) > 0 ? at - Number(lastTalkAt) : Infinity;
  if (t.name === 'social' && sinceTalk < c.minTalkGapMs) veto.push('just-talked');

  let would = 'rest';
  // 最急的是「想歇」时，骰子中了也不该派活——那会变成「越累越忙」。
  if (hit && t.name !== 'rest') would = t.name === 'social' ? 'talk' : 'do';
  const why = hit
    ? `骰子 ${roll.toFixed(2)} < ${chance.toFixed(2)}，${NEED_TEXT[t.name]}`
    : `骰子 ${roll.toFixed(2)} ≥ ${chance.toFixed(2)}，今天先不动`;
  return { roll, chance, veto, would, need: t, why };
}

/** 记一条影子账：她本该做什么、被什么拦住、实际上一轮做了什么。 */
export function recordDesireShadow({
  root = '', cfg = {}, at = Date.now(), needs = {}, desire = null, actual = '', fsImpl = fs
} = {}) {
  const c = resolveNeedsConfig(cfg);
  const file = absPath(root, c.shadowFile);
  const row = {
    at,
    day: localDayOf(at),
    needs: {
      social: Math.round(clamp01(needs.social) * 100) / 100,
      curiosity: Math.round(clamp01(needs.curiosity) * 100) / 100,
      rest: Math.round(clamp01(needs.rest) * 100) / 100
    },
    need: desire?.need?.name ?? null,
    roll: desire ? Math.round(desire.roll * 1000) / 1000 : null,
    chance: desire ? Math.round(desire.chance * 1000) / 1000 : null,
    veto: Array.isArray(desire?.veto) ? desire.veto : [],
    would: desire?.would ?? 'rest',
    actual: String(actual ?? ''),
    shadow: c.shadow
  };
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    let rows = [];
    try {
      rows = String(fsImpl.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { rows = []; }
    rows.push(row);
    if (rows.length > c.shadowKeep) rows = rows.slice(-c.shadowKeep);
    fsImpl.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return { ok: true, file };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 80) };
  }
}

// ── 意图账（BDI 的 I）：她说了要做的事，要留住，不能每轮重想 ----------------
export function readIntention({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  let obj = null;
  try { obj = JSON.parse(fsImpl.readFileSync(absPath(root, c.intentionFile), 'utf8')); } catch { obj = null; }
  if (!obj || typeof obj !== 'object' || typeof obj.what !== 'string' || !obj.what.trim()) return null;
  return obj;
}

export function writeIntention({ root = '', cfg = {}, at = Date.now(), what = '', kind = 'do', ttlMs = 7200000, fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  const text = String(what ?? '').trim().slice(0, 100);
  if (!text) return { ok: false, reason: 'empty' };
  const rec = { what: text, kind: String(kind), createdAt: at, expiresAt: at + Math.max(60000, Number(ttlMs) || 0) };
  try {
    const file = absPath(root, c.intentionFile);
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    fsImpl.writeFileSync(file, JSON.stringify(rec, null, 2), 'utf8');
    return { ok: true, intention: rec };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 80) };
  }
}

export function clearIntention({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolveNeedsConfig(cfg);
  try { fsImpl.unlinkSync(absPath(root, c.intentionFile)); return { ok: true }; } catch { return { ok: false }; }
}

/** 意图过期了吗（到点就放她走，不硬撑）。 */
export function intentionExpired(intention, at = Date.now()) {
  if (!intention) return true;
  const exp = Number(intention.expiresAt);
  if (!Number.isFinite(exp)) return true;
  return at > exp;
}

export const DEFAULTS = NEEDS_DEFAULTS;
