// lib-relations-graph.mjs — 小吉的社交关系网（2026-11-19）
//
// 只做一件事：把她「已经记着的东西」聚合成一张图，给控制台看。
// 不新建第二套账本 —— 数据全部来自现有权威源：
//   · state/emotion.db        人物档案（person）+ 她对每个人的感觉（feeling.affection/anger）
//   · state/emotion.db        人物之间的关系（person_relation，她手动记的 A↔B）
//   · config.json             ownerQQ（谁算「家人」）
//   · state/social-v2.json    memberImpressions（群友印象，按名字对齐）
//   · relation-tiers / axes   身份阶梯 + 五轴动态（2026-11-27 补：由 bridge 现算后传入）
//
// 设计铁律（对齐 11-18 记忆库统筹结论）：
//   1. 只读：本模块不写任何文件/数据库，异常一律降级成空图。
//   2. 不搬数据：好感仍以 emotion.db 为准，图里只是投影，不做二次记账。
//      阶梯/五轴同理：由 bridge 的 tierStore/axesStore 现算后传进来（衰减已算好），
//      本模块不自己读账本、不重算态度分——否则迟早和主链路两套口径打架。
//   3. 隐私：本模块只供本机控制台（127.0.0.1 + token）使用，不接 MCP 公开层。
//   4. 稳定：任何字段缺失都不报错，页面拿到的永远是 {ok,nodes,edges,meta}。

import fs from 'node:fs';
import path from 'node:path';
// C10：印象 traits 已升级为 { text, evidence, at, conf }，关系图只投影可注入的那部分文本。
import { visibleTraitTexts } from './impression-trait.js';
import { fileURLToPath } from 'node:url';
import { createEmotionDb } from './emotion/emotion-db.js';
import { decayEmotionRecord, resolveEmotionConfig } from './emotion/emotion-lib.js';
import { TIERS, tierIndex } from './relation-tiers.js';
import { composeAttitudeScore } from './relationship-lib.js';
import { resolveAffinityConfig } from './affinity/affinity-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DB = process.env.EMOTION_DB_PATH || path.join(ROOT, 'state', 'emotion.db');
const DEFAULT_CONFIG = path.join(ROOT, 'config.json');
const DEFAULT_SOCIAL = path.join(ROOT, 'state', 'social-v2.json');

/** 好感档位：与 affinity-lib / relation-stance 同一口径（hostile 20 / wary 40 / warm 78）。 */
export const BANDS = Object.freeze({
  hostile: { key: 'hostile', label: '讨厌', color: '#e05561', min: -Infinity, max: 20 },
  wary: { key: 'wary', label: '警惕', color: '#e0a24a', min: 20, max: 40 },
  neutral: { key: 'neutral', label: '一般', color: '#7a8ea8', min: 40, max: 78 },
  warm: { key: 'warm', label: '喜欢', color: '#4fb286', min: 78, max: Infinity }
});

/**
 * 身份词表（2026-11-20）。
 * 一个人可以同时是「同事」和「朋友」——身份是集合，不是档位；好感只是她对这个人的感觉强度。
 * 识别口径保守：只认人物标签 / 备注 / 圈层里明确写出来的词，不按互动量或好感去猜。
 */
export const ROLES = Object.freeze([
  { key: 'family', label: '家人', color: '#d9a520', words: ['家人', '爸爸', '妈妈', '老爸', '老妈', '老公', '老婆', '儿子', '女儿', '哥哥', '姐姐', '弟弟', '妹妹', '亲戚'] },
  { key: 'colleague', label: '同事', color: '#3f6fd8', words: ['同事', '同僚', '上司', '老板', '领导', '下属', '属下', '合伙人'] },
  { key: 'classmate', label: '同学', color: '#8b6fd8', words: ['同学', '室友', '校友', '老师', '学生', '师兄', '师姐', '学弟', '学妹'] },
  { key: 'friend', label: '朋友', color: '#4fb286', words: ['朋友', '好友', '闺蜜', '兄弟', '哥们', '姐妹', '发小', '死党', '老铁'] },
  { key: 'client', label: '客户', color: '#c07a2a', words: ['客户', '甲方', '乙方', '合作方', '供应商', '商家', '买家', '卖家'] },
  { key: 'net', label: '网友', color: '#7a8ea8', words: ['网友', '群友', '路人', '粉丝'] }
]);

/** 从她记下的内容里取身份：多值、互不排斥；没有任何确凿词就返回空数组（宁可不标）。 */
export function rolesOf({ tags = [], note = '', circle = '', isOwner = false } = {}) {
  const hits = new Set();
  if (isOwner || circle === 'family' || circle === '家人') hits.add('family');
  const hay = [...tags, note, circle].join(' ');
  for (const role of ROLES) {
    if (hits.has(role.key)) continue;
    if (role.words.some((w) => hay.includes(w))) hits.add(role.key);
  }
  return ROLES.filter((r) => hits.has(r.key));
}

export function bandOf(affection) {
  const v = Number(affection);
  if (!Number.isFinite(v)) return BANDS.neutral.key;
  if (v < 20) return 'hostile';
  if (v < 40) return 'wary';
  if (v < 78) return 'neutral';
  return 'warm';
}

/**
 * 判定档位（2026-11-27）：与 relation-stance-lib.stanceOf 同一口径，
 * 阈值来自 affinity 配置；没有关系数据就是 unknown（未判定），绝不默认成敌对。
 */
export function stanceBandOf(score, acfg = {}) {
  if (score === null || score === undefined || score === '') return 'unknown';
  const v = Number(score);
  if (!Number.isFinite(v)) return 'unknown';
  const hostile = Number.isFinite(Number(acfg.hostile)) ? Number(acfg.hostile) : 20;
  const wary = Number.isFinite(Number(acfg.wary)) ? Number(acfg.wary) : 40;
  const base = Number.isFinite(Number(acfg.base)) ? Number(acfg.base) : 60;
  const warm = Number.isFinite(Number(acfg.warmOffset)) ? Number(acfg.warmOffset) : 18;
  if (v < hostile) return 'hostile';
  if (v < wary) return 'wary';
  if (v > base + warm) return 'warm';
  return 'neutral';
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function parseTags(raw) {
  try {
    const arr = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function safeName(p) {
  return String(p.alias || p.name || p.qq || '').trim();
}

// emotion.db 只读连接按路径复用，避免每个请求重开。
const dbCache = new Map();
function getDb(dbPath) {
  const key = path.resolve(dbPath);
  if (!dbCache.has(key)) {
    dbCache.set(key, createEmotionDb(key, { readOnly: true, log: () => {} }));
  }
  return dbCache.get(key);
}

// social-v2.json 按 mtime 缓存，365KB 不必每次重建。
let socialCache = { file: '', mtime: 0, impressions: new Map() };
function loadImpressions(file) {
  try {
    const st = fs.statSync(file);
    if (socialCache.file === file && socialCache.mtime === st.mtimeMs) return socialCache.impressions;
    const json = readJson(file, {}) || {};
    const map = new Map();
    for (const conv of Object.values(json.conversations || {})) {
      const imp = conv?.memberImpressions || {};
      for (const [name, rec] of Object.entries(imp)) {
        if (!name || !rec) continue;
        const traits = visibleTraitTexts(rec.traits);
        const prev = map.get(name);
        const merged = prev ? [...new Set([...prev.traits, ...traits])] : traits;
        map.set(name, {
          traits: merged.slice(0, 6),
          strength: Math.max(Number(prev?.strength) || 0, Number(rec.strength) || 0),
          interactionCount: (Number(prev?.interactionCount) || 0) + (Number(rec.interactionCount) || 0)
        });
      }
    }
    socialCache = { file, mtime: st.mtimeMs, impressions: map };
    return map;
  } catch {
    return new Map();
  }
}

// 阶梯/五轴快照按「说话人名字」对齐（和印象同一套保守口径）；
// 同一个人可能在多个会话各有一条记录，取更有代表性的那条。
function indexBySender(list, better) {
  const map = new Map();
  for (const rec of Array.isArray(list) ? list : []) {
    const name = String(rec?.sender || '').trim();
    if (!name) continue;
    const prev = map.get(name);
    map.set(name, prev ? better(prev, rec) : rec);
  }
  return map;
}

const round1 = (v) => Math.round(Number(v) * 10) / 10;

/**
 * 记仇账（affinity.json）按人聚合：账本键是「会话::说话人」，一个人可能在多个会话各有一条。
 * 取「最近出现过」的那条；都没 lastSeen 时取好感分更高的那条（宁可不冤人）。
 */
function indexAffinity(people) {
  const map = new Map();
  for (const [id, rec] of Object.entries(people || {})) {
    const sep = String(id).indexOf('::');
    const sender = sep < 0 ? String(id) : String(id).slice(sep + 2);
    if (!sender || !rec) continue;
    const score = Number(rec.score);
    const display = Number(rec.display ?? rec.score);
    const pick = {
      sender,
      score: Number.isFinite(score) ? score : null,
      display: Number.isFinite(display) ? display : null,
      lastSeen: Number(rec.lastSeen) || 0
    };
    const prev = map.get(sender);
    if (!prev
      || pick.lastSeen > prev.lastSeen
      || (pick.lastSeen === prev.lastSeen && (pick.display ?? -Infinity) > (prev.display ?? -Infinity))) {
      map.set(sender, pick);
    }
  }
  return map;
}

/**
 * 构建关系图。
 * @param {{dbPath?:string, configPath?:string, socialPath?:string, limit?:number,
 *          tiers?:Array, axes?:Array, affinity?:object}} opts
 *   tiers/axes 是 bridge 里 tierStore.snapshot() / axesStore.snapshot() 的原样数组；
 *   affinity 是 affinityStore.snapshot().people（记仇账，用于算统筹态度分）。
 *   缺省就不画阶梯/动态/判定（不自己去读账本重算，避免和主链路口径漂移）。
 * @returns {{ok:boolean, generatedAt:number, nodes:Array, edges:Array, meta:object}}
 */
export function buildRelationsGraph(opts = {}) {
  const dbPath = opts.dbPath || DEFAULT_DB;
  const configPath = opts.configPath || DEFAULT_CONFIG;
  const socialPath = opts.socialPath || DEFAULT_SOCIAL;
  const limit = Math.max(1, Math.min(2000, Number(opts.limit) || 400));

  const empty = {
    ok: false, generatedAt: Date.now(), nodes: [], edges: [],
    meta: { people: 0, relations: 0, bands: {}, ownerQQ: '', note: '没有读到人物档案' }
  };

  try {
    const cfg = readJson(configPath, {}) || {};
    const ecfg = resolveEmotionConfig(cfg);
    const now = Date.now();
    const ownerQQ = String(cfg.ownerQQ || '').trim();
    const db = getDb(dbPath);
    if (!db.available) return empty;

    const people = db.listPeople(limit);
    const relations = db.listRelations({ limit: 1000 });
    const impressions = loadImpressions(socialPath);
    const tierBy = indexBySender(opts.tiers, (a, b) => (tierIndex(b?.tier) > tierIndex(a?.tier) ? b : a));
    const axesBy = indexBySender(opts.axes, (a, b) => ((Number(b?.affinity) || 0) > (Number(a?.affinity) || 0) ? b : a));
    const affinityBy = indexAffinity(opts.affinity);
    // 判定阈值与提示词同一份配置（affinity.hostile/wary/base + warmOffset 18）。
    const acfg = resolveAffinityConfig(cfg);
    const thresholds = { hostile: acfg.hostile, wary: acfg.wary, base: acfg.base, warmOffset: 18 };

    const nodes = [];
    const edges = [];

    // 中心节点：小吉自己。她自己不算 person 表里的人，单独给一个。
    nodes.push({
      id: 'self', qq: '', name: '小吉', display: '小吉（小鲸鱼）',
      circle: 'self', band: 'self', label: '她自己',
      affection: null, anger: null, interactions: 0, lastSeen: 0,
      tags: [], roles: [], roleKeys: [], note: '所有线都从这里发出去', impressions: [],
      tier: null, dynamics: null, attitude: null
    });

    const bands = { hostile: 0, wary: 0, neutral: 0, warm: 0, family: 0, unknown: 0 };
    const roleCount = {};
    const tierCount = {};

    for (const p of people) {
      const qq = String(p.qq || '');
      if (!qq) continue;
      // 即时情绪按半衰期衰减到此刻再展示（2026-11-28 修）：
      // feeling 表存的是「写入那一瞬」的快照，直接读会把 12 天前的好感 11.6 当成现在，
      // 而它其实早已回落到基线 55；怒气同理（半衰期 90 分钟，十几天前的气早消了）。
      // 这里只读内存副本，不写库。
      const rec = db.loadPersonRecord(qq);
      if (rec) decayEmotionRecord(rec, ecfg, now);
      const feeling = rec ? { emotions: rec.emotions, updatedAt: now } : db.feelingRow(qq);
      const affection = Number(feeling?.emotions?.affection);
      const anger = Number(feeling?.emotions?.anger);
      const aff = Number.isFinite(affection) ? Math.round(affection) : null;
      const circle = String(p.circle || '').trim() || (ownerQQ && qq === ownerQQ ? 'family' : 'outsider');

      const display = safeName(p);
      const nameKey = String(p.name || '').trim();
      const imp = impressions.get(nameKey) || impressions.get(display) || null;
      const axRec = axesBy.get(nameKey) || axesBy.get(display) || null;

      // 判定（2026-11-27 改）：不再用 emotion.db 的即时感觉（那是「她这一刻被带到什么情绪」，
      // 会被最近一句话带偏），改用与提示词同源的统筹态度分：记仇分 × 多轴综合，记仇优先。
      // 没有账可查就是「未判定」，绝不把没数据的人默认成讨厌。
      const affRec = affinityBy.get(nameKey) || affinityBy.get(display) || null;
      const grudge = affRec && affRec.display !== null ? Math.round(affRec.display * 10) / 10 : null;
      const composed = composeAttitudeScore({
        grudgeScore: grudge,
        axes: axRec?.axes || null,
        thresholds
      });
      const attitudeScore = composed.score === null ? null : Math.round(composed.score * 10) / 10;
      const band = circle === 'family' ? 'family' : stanceBandOf(attitudeScore, thresholds);
      if (bands[band] != null) bands[band] += 1;
      const attitude = attitudeScore === null ? null : {
        score: attitudeScore,
        source: composed.source,
        reason: composed.reason,
        grudge,
        axesScore: composed.axesScore === null ? null : Math.round(composed.axesScore * 10) / 10
      };

      const tags = parseTags(p.tags);
      const roles = rolesOf({ tags, note: String(p.note || ''), circle, isOwner: ownerQQ && qq === ownerQQ });
      for (const r of roles) roleCount[r.key] = (roleCount[r.key] || 0) + 1;

      // 身份阶梯：账本里有就用账本；没有就按现有信号做**只读投影**（不落账、不改提示词口径）。
      // 2026-11-28 补：老成员（如 13366 次互动的萌物小宝）在多轴账本上线前就聊过，
      // 账本里没有记录，页面显示「无阶梯」——这不等于不熟，只是没账。
      // 投影只到「网友」：熟人及以上必须经质量验证，绝不在展示层白送。
      const tierRec = tierBy.get(nameKey) || tierBy.get(display) || null;
      const interactions = Number(p.interactions) || 0;
      let tier = null;
      if (circle === 'family') {
        // 老大/家人不参与「挣身份」的阶梯：他本来就该在最上面。
        // 2026-11-28 修：之前回填把老大的群昵称也按普通成员算成网友，面板显示「我都不是熟人」。
        tier = {
          key: 'family', name: '家人', since: 0, days: null, verified: true,
          projected: false, family: true
        };
      } else if (grudge !== null && grudge < thresholds.hostile) {
        tier = {
          key: 'stranger', name: '陌生', since: 0, days: null, verified: false, projected: true,
          reason: `记仇分 ${grudge} 低于敌对线 ${thresholds.hostile}`
        };
      } else if (tierRec) {
        tier = {
          key: tierRec.tier || 'stranger',
          name: (TIERS.find((t) => t.key === tierRec.tier) || TIERS[0]).name,
          since: Number(tierRec.since) || 0,
          days: Number(tierRec.since) ? Math.max(0, Math.floor((now - Number(tierRec.since)) / 86400_000)) : null,
          verified: !!tierRec.verified,
          projected: false
        };
      } else if (axRec || interactions >= 3) {
        tier = {
          key: 'net', name: (TIERS.find((t) => t.key === 'net') || TIERS[1]).name,
          since: 0, days: null, verified: false, projected: true,
          reason: axRec ? '有多轴账、阶梯尚未落定' : `历史互动 ${interactions} 次，按面熟估算`
        };
      }
      if (tier && !tier.family) tierCount[tier.key] = (tierCount[tier.key] || 0) + 1;

      // 关系动态：五轴 + 综合亲近度 + 阶段 + 多久没聊（衰减已在快照里算好）。
      const dynamics = axRec ? {
        stage: axRec.stage?.key || '',
        stageName: axRec.stage?.name || '',
        affinity: Number.isFinite(Number(axRec.affinity)) ? Math.round(Number(axRec.affinity) * 10) : null,
        axes: axRec.axes
          ? Object.fromEntries(Object.entries(axRec.axes).map(([k, v]) => [k, round1(v)]))
          : null,
        familiarity: axRec.familiarity || null,
        idleDays: Number.isFinite(Number(axRec.idleDays)) ? Number(axRec.idleDays) : null
      } : null;

      nodes.push({
        id: `qq:${qq}`,
        qq,
        name: String(p.name || ''),
        display,
        circle,
        band,
        label: circle === 'family' ? '家人' : (band === 'unknown' ? '未判定' : BANDS[band]?.label || '一般'),
        attitude,
        affection: aff,
        anger: Number.isFinite(Number(anger)) ? Math.round(Number(anger)) : null,
        // 基线一起给前端：和基线持平的「怒气 8」其实是平静，不是对她有火。
        affectionBaseline: Math.round(Number(ecfg.baseline.affection) || 0),
        angerBaseline: Math.round(Number(ecfg.baseline.anger) || 0),
        interactions: Number(p.interactions) || 0,
        lastSeen: Number(p.last_seen) || 0,
        tags,
        roles: roles.map((r) => ({ key: r.key, label: r.label, color: r.color })),
        roleKeys: roles.map((r) => r.key),
        note: String(p.note || ''),
        impressions: imp ? imp.traits : [],
        tier,
        dynamics
      });

      // 她 → 这个人：线的粗细按互动量（对数压缩，13366 次不会把别人压成一条线）。
      const w = Math.log10(1 + Math.max(0, Number(p.interactions) || 0)) / 4;
      edges.push({
        from: 'self', to: `qq:${qq}`, kind: 'feels',
        weight: Math.max(0.15, Math.min(1, w)),
        label: '',
        note: ''
      });
    }

    // 人物 ↔ 人物：只画她手动记过的。
    let relationCount = 0;
    for (const r of relations) {
      const from = `qq:${r.from_qq}`;
      const to = `qq:${r.to_qq}`;
      if (!nodes.some((n) => n.id === from) || !nodes.some((n) => n.id === to)) continue;
      edges.push({
        from, to, kind: String(r.kind || 'related'),
        weight: Math.max(0.15, Math.min(1, Number(r.weight) || 1)),
        label: String(r.kind || ''),
        note: String(r.note || '')
      });
      relationCount += 1;
    }

    // 排序：家人/讨厌/喜欢的人先看，再按互动量。
    const order = { family: 0, hostile: 1, warm: 2, wary: 3, neutral: 4, unknown: 5 };
    nodes.sort((a, b) => {
      if (a.id === 'self') return -1;
      if (b.id === 'self') return 1;
      const d = (order[a.band] ?? 9) - (order[b.band] ?? 9);
      if (d) return d;
      return b.interactions - a.interactions;
    });

    return {
      ok: true,
      generatedAt: Date.now(),
      nodes,
      edges,
      meta: {
        people: nodes.length - 1,
        shown: nodes.length - 1,
        relations: relationCount,
        bands,
        roles: roleCount,
        roleDefs: ROLES.map((r) => ({ key: r.key, label: r.label, color: r.color, count: roleCount[r.key] || 0 })),
        tiered: nodes.filter((n) => n.tier && !n.tier.family).length,
        tierDefs: TIERS.map((t) => ({ key: t.key, name: t.name, count: tierCount[t.key] || 0 })),
        dynamic: nodes.filter((n) => n.dynamics).length,
        ownerQQ,
        source: 'emotion.db person/feeling + person_relation + social-v2 memberImpressions + relation-tiers/affinity-axes/affinity snapshot'
      }
    };
  } catch (error) {
    return { ...empty, meta: { ...empty.meta, note: `构建失败：${error?.message ?? error}` } };
  }
}
