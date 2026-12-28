// 休息倾向接真情绪（2026-12-08）
//
// 为什么不再用纯哈希：调度器的 mood 原来是 `moodFor(at)` —— 拿时间当种子抖出一个 0~1，
// 好处是可复算，坏处是它跟她此刻的状态**毫无关系**：熬夜到凌晨三点、刚被骂、刚被哄好，
// 算出来的「想不想歇」一模一样。那不像人，像定时器。真实情绪库（emotion.db）里已经有
// 12 维心情了，不用它等于白记。
//
// 为什么失败必须回退哈希：情绪读库是**体验层增强**，不是调度前提。库不存在、
// node:sqlite 不可用、表结构没建、只读锁冲突——任何一种都不该让常驻循环停下来。
// 所以本模块对外只承诺一件事：`resolveMood` 永不抛错；读不到就退回旧哈希，
// 行为与改造前逐位相同（同 at 同结果），调度照常转，只是这轮「不那么活」。
import path from 'node:path';

import { createEmotionDb } from '../emotion/emotion-db.js';
import { resolveEmotionConfig } from '../emotion/emotion-lib.js';
import { clampNumStrict as clampNum } from '../shared-utils.js';

export const MOOD_DEFAULTS = Object.freeze({
  enabled: true,           // 默认开：体验增强，关了也不影响调度（回退哈希）
  dbFile: 'state/emotion.db',
  floor: 0.05,             // 下限：永远给「还想动一下」留一线，不至于彻底不动
  ceiling: 0.9,            // 上限：再累也不会把「想歇」钉成 1，连歇上限仍能把她拉起来
  weight: 1.2,             // 情绪差量→休息倾向的放大倍数（1 = 原始刻度）
  vetoAnger: 65,           // 生气到这个水位，越界动作（发消息等）直接否决
  vetoIrritated: 70,       // 烦躁同理
  vetoActions: Object.freeze(['publish', 'comment', 'dm', 'upload', 'group_message'])
});

// 各维度对「想休息」的方向与力度。
// fatigue 权重最高：困了就是想歇，这是最直接的信号；负性情绪都是「心累」，
// 权重次之；正性情绪是反向拉回「还想玩」。
// 注意用**相对基线的差量**而不是绝对值：joy 基线 45 分、content 基线 50 分，
// 拿绝对值直接算，她「平静时」就已经像很兴奋了；只有「比平时更高」才算精神。
const REST_WEIGHTS = Object.freeze({
  fatigue: 1,
  anger: 0.6,
  sadness: 0.5,
  anxiety: 0.5,
  irritated: 0.5,
  disappointed: 0.4,
  lonely: 0.4
});
// 正性权重刻意压低：实测她长期 joy≈84 / affection≈99（远高于基线），
// 若让「被喜欢」也算精神，pull 会常年压满，mood 直接钉在 floor 上——
// 情绪就退化成常量，反而比哈希更没有信息量。真正决定「还撑不撑得住」的是困倦，
// 正性只做小幅拉回。改完白天 mood≈0.3（干活）、深夜 fatigue 上来 mood≈0.7+（想歇）。
const CALM_WEIGHTS = Object.freeze({
  joy: 0.2,
  affection: 0.1,
  content: 0.2,
  playfulness: 0.2
});
// 0.5 是中位基准；差量按 0~100 归一化后再乘这个系数，让「满格困」≈ +0.3 左右。
const MOOD_SCALE = 0.5;



/** 配置解析：坏值一律夹到安全区间，绝不把 NaN 带进调度。 */
export function resolveMoodConfig(cfg = {}) {
  const raw = cfg?.autonomous?.mood;
  if (raw === false) return { ...MOOD_DEFAULTS, enabled: false, vetoActions: [...MOOD_DEFAULTS.vetoActions] };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = MOOD_DEFAULTS;
  const floor = clampNum(r.floor, 0, 1) ?? d.floor;
  const ceiling = clampNum(r.ceiling, 0, 1) ?? d.ceiling;
  const vetoActions = Array.isArray(r.vetoActions) && r.vetoActions.length
    ? r.vetoActions.map((a) => String(a)).filter(Boolean)
    : [...d.vetoActions];
  return {
    enabled: r.enabled !== false,
    dbFile: typeof r.dbFile === 'string' && r.dbFile.trim() ? r.dbFile.trim() : d.dbFile,
    // floor 高于 ceiling 时以 floor 为准（ceil 跟着抬）：宁可「更容易歇」，
    // 也不要出现 clamp 区间上下颠倒导致情绪彻底失效。
    floor: Math.min(floor, ceiling),
    ceiling: Math.max(floor, ceiling),
    weight: clampNum(r.weight, 0, 3) ?? d.weight,
    vetoAnger: clampNum(r.vetoAnger, 0, 100) ?? d.vetoAnger,
    vetoIrritated: clampNum(r.vetoIrritated, 0, 100) ?? d.vetoIrritated,
    vetoActions
  };
}

/**
 * 旧哈希（与 scripts/autonomous-scheduler.mjs 的 moodFor 逐位相同）。
 * 保留它不是怀旧：它保证「读不到情绪」时行为与改造前完全一致，
 * 线上出问题时能立刻判断「是情绪接错了」还是「调度本来就这样」。
 */
export function hashMood(at) {
  let h = (Number(at) ^ 0x51ed270b) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 只读打开情绪库读 mood 表。
 * 任何失败（文件不存在 / 打不开 / 缺表 / 坏值）一律返回 null，不抛错。
 */
export function readMoodEmotions({ root = '', cfg = {}, dbFile } = {}) {
  const c = resolveMoodConfig(cfg);
  const rel = typeof dbFile === 'string' && dbFile.trim() ? dbFile.trim() : c.dbFile;
  const abs = path.isAbsolute(rel) ? rel : path.join(root || '', rel);
  let db = null;
  try {
    db = createEmotionDb(abs, { readOnly: true, log: () => {} });
    if (!db || db.available === false) return null;
    const row = db.moodRow(resolveEmotionConfig(cfg));
    const emotions = row?.emotions && typeof row.emotions === 'object' ? row.emotions : null;
    const updatedAt = Number(row?.updatedAt) || 0;
    if (!emotions) return null;
    // 表是空的：moodRow 会按基线补齐 12 维，看起来「读到了」，其实是编的。
    // 基线全套算出来正好 0.5（和哈希无关），没有任何信息量，当没数据更诚实。
    if (updatedAt <= 0) return null;
    // 真实疲惫（合成口径）要靠 fatigueLoad：主观值会被聊天压低，只看它会误判她不累。
    const rec = db.loadMoodRecord();
    const load = Number(rec?.fatigueLoad);
    return { emotions, updatedAt, fatigueLoad: Number.isFinite(load) ? load : null };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* 关不掉也不影响调度 */ }
  }
}

/**
 * 情绪 → 「想休息」倾向（0~1，越大越想歇）。
 * 单调性要求：高 fatigue > 基线 > 高 joy，这条不能破 —— 判据就是靠它锁的。
 */
export function emotionToMood(emotions, opts = {}) {
  const d = MOOD_DEFAULTS;
  const baseline = opts.baseline && typeof opts.baseline === 'object'
    ? opts.baseline
    : resolveEmotionConfig({}).baseline;
  const floor = clampNum(opts.floor, 0, 1) ?? d.floor;
  const ceiling = clampNum(opts.ceiling, 0, 1) ?? d.ceiling;
  const lo = Math.min(floor, ceiling);
  const hi = Math.max(floor, ceiling);
  const weight = clampNum(opts.weight, 0, 3) ?? d.weight;
  const neutral = Math.min(hi, Math.max(lo, 0.5));

  if (!emotions || typeof emotions !== 'object') return neutral;

  let push = 0; // 更想歇
  let pull = 0; // 更想玩
  let seen = 0;
  for (const [dim, w] of Object.entries(REST_WEIGHTS)) {
    const v = Number(emotions[dim]);
    if (!Number.isFinite(v)) continue;
    seen++;
    const base = Number(baseline[dim]);
    // 基线缺失时按当前值兜底（差量 0）：不猜她的「正常水位」，也不编造。
    push += w * ((v - (Number.isFinite(base) ? base : v)) / 100);
  }
  for (const [dim, w] of Object.entries(CALM_WEIGHTS)) {
    const v = Number(emotions[dim]);
    if (!Number.isFinite(v)) continue;
    seen++;
    const base = Number(baseline[dim]);
    pull += w * ((v - (Number.isFinite(base) ? base : v)) / 100);
  }
  if (!seen) return neutral;

  const raw = 0.5 + weight * (push - pull) * MOOD_SCALE;
  const mood = Math.min(hi, Math.max(lo, raw));
  return Math.round(mood * 10000) / 10000;
}

/**
 * 情绪否决：生气/烦躁到某个水位时，越界动作（发消息、评论、上传等）这轮不做。
 * 只说「为什么否决哪个动作」，不改情绪本身 —— 情绪是她的，动作是她的权限问题。
 */
export function moodVeto(emotions, cfgMood = {}, action = '') {
  const c = cfgMood && typeof cfgMood === 'object' ? cfgMood : {};
  const vetoAnger = clampNum(c.vetoAnger, 0, 100) ?? MOOD_DEFAULTS.vetoAnger;
  const vetoIrritated = clampNum(c.vetoIrritated, 0, 100) ?? MOOD_DEFAULTS.vetoIrritated;
  const list = Array.isArray(c.vetoActions) && c.vetoActions.length
    ? c.vetoActions.map((a) => String(a))
    : [...MOOD_DEFAULTS.vetoActions];
  const act = String(action ?? '').trim();
  if (!act) return { veto: false, reason: '未指定动作，不做否决判定' };
  if (!emotions || typeof emotions !== 'object') return { veto: false, reason: '无情绪数据，不否决' };
  if (!list.includes(act)) return { veto: false, reason: `${act} 不在情绪否决名单内` };

  const anger = Number(emotions.anger) || 0;
  const irritated = Number(emotions.irritated) || 0;
  const r1 = (n) => Math.round(n * 10) / 10;
  if (anger >= vetoAnger) {
    return { veto: true, reason: `生气 ${r1(anger)} 分（阈值 ${vetoAnger}），这轮不派 ${act}` };
  }
  if (irritated >= vetoIrritated) {
    return { veto: true, reason: `烦躁 ${r1(irritated)} 分（阈值 ${vetoIrritated}），这轮不派 ${act}` };
  }
  return { veto: false, reason: `生气 ${r1(anger)} / 烦躁 ${r1(irritated)} 均未到阈值` };
}

/**
 * 编排入口：给调度循环一个「此刻想不想歇」的数。
 * 契约：**永不抛错**。配置关 / 读库失败 → source:'hash'，mood 与旧实现逐位相同。
 * @returns {{mood:number, source:'emotion'|'hash', emotions:object|null, updatedAt:number, veto:{veto:boolean, reason:string}}}
 */
export function resolveMood({ root = '', cfg = {}, at = Date.now(), action = '' } = {}) {
  const c = resolveMoodConfig(cfg);
  // at 缺失/非法时取当前时刻：哈希对 NaN 会恒等 0，那等于每轮都想歇，不能这么退化。
  const t = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const fallback = { mood: hashMood(t), source: 'hash', emotions: null, updatedAt: 0 };
  try {
    if (!c.enabled) return { ...fallback, veto: moodVeto(null, c, action) };
    const row = readMoodEmotions({ root, cfg, dbFile: c.dbFile });
    if (!row) return { ...fallback, veto: moodVeto(null, c, action) };
    const mood = emotionToMood(row.emotions, {
      baseline: resolveEmotionConfig(cfg).baseline,
      floor: c.floor,
      ceiling: c.ceiling,
      weight: c.weight
    });
    return {
      mood,
      source: 'emotion',
      emotions: row.emotions,
      updatedAt: row.updatedAt,
      fatigueLoad: row.fatigueLoad ?? null,
      veto: moodVeto(row.emotions, c, action)
    };
  } catch {
    // 保险丝：上面每一层都已 try 过，这里只防未来改动引入的新异常把调度带停。
    return { ...fallback, veto: { veto: false, reason: '读情绪失败，不否决' } };
  }
}
