// 好感度系统（2026-10-26）—— 与 roast-lib 怼人模式联动的「记仇账本」。
//
// ── 为什么需要它 ───────────────────────────────────────────────────────────
// 怼人模式的升档依据是「回看窗口里他连骂了几条」，人一走、窗口一滚就清零：
// 昨天把她骂到火力全开的人，今天回来正常说话，她完全不记得——这不像是孩子，
// 像金鱼。好感度把「这个人对我好不好」变成随时间累积的账：
//
//   · 攻击 → 掉好感（脏话掉得更快）
//   · 好感低 → 怼人模式门槛降低（警惕：提前上强度；敌对：一句攻击直接火力全开）
//   · 哄（道歉/夸/谢谢）→ 回血，但有每日上限 —— **必须慢慢哄好**，一句"对不起"
//     就翻篇的不是记仇，是没脾气
//   · 长期不联系 → 向基线 60 缓慢自然回落（恨意随时间淡，但以天计）
//
// ── 设计约束（别改坏）────────────────────────────────────────────────────
// 1. **召回宽松，判断前置**。和 roast-lib 同一哲学：词表只负责"这条消息值得看"，
//    真正定罪交给有上下文的模型。但好感度的加减是**自动记账**，没有模型把关，
//    所以这里的召回必须比 roast 更保守：
//    · 一条消息同时命中攻击词和哄词 → 只记攻击，不记哄（阴阳怪气的"真厉害哦"
//      里也有"厉害"，先判攻击就把它挡住了）；
//    · 群聊必须带指向她的词（你/鲸鱼/模型…，与 roast 的指向门槛同一套），
//      别人对别人说"谢谢"不该给她涨好感。
// 2. **老大也入账（2026-11-17 老大拍板改）**。原设计是 isOwner 恒跳过，导致
//    好感账本 state/affinity.json 从未生成、亲密度第①项恒为 0。现放开 owner 写入与读取；
//    怼人档位另有 buildRoastNudge 的 isOwner→tier0 硬保护，不会因入账升级成对老大开火。
// 3. **独立状态文件**。state/affinity.json，不进 social-v2.json——那个文件的
//    保存白名单漏过一次字段（feedLicense 事故），独立文件从结构上杜绝同类 bug。
// 4. **身份用「会话+昵称」**。入站消息里没有稳定的 userId（群昵称随时可改），
//    改昵称等于换了个人——这是 v1 的已知局限，等链路上有稳定 uid 再升级。
// 5. **成本为零**。记账纯本地字符串匹配，不花 token；注入（记仇提示）只在
//    低好感的人真的在说话时才非空。

import fs from 'node:fs';
import path from 'node:path';
import { detectRoast } from './roast-lib.js';

// ── 参数（config.json socialV2.affinity 可覆盖，未配置走这里）──────────────
export const AFFINITY_DEFAULTS = Object.freeze({
  enabled: true,
  base: 60,        // 初始好感 / 自然回落的目标线
  attackPenalty: 14, // 每条攻击消息扣多少
  dirtyPenalty: 26,  // 脏话类攻击扣多少（更重）
  kindGain: 2,     // 每条哄/夸回多少血
  kindDailyCap: 6, // 每人每天靠哄最多回多少 —— 「慢慢哄好」就是这条
  driftPerDay: 1,  // 低于基线时每天自然回多少（不哄也会慢慢淡，但很慢）
  minScore: -60,   // 2026-11-19：好感下限（负值域）——恨有深浅，不再所有敌人都挤在 0 分
  warmPerHour: 6,  // 2026-11-17：平滑升温上限（被哄后 display 每小时最多爬多少）
  coolPerHour: 4,  // 2026-11-17：平滑降温上限（挨骂后 display 每小时最多跌多少，比升温慢）
  wary: 40,        // 低于此 = 警惕：怼人档位提前一档 + 记仇提示注入
  hostile: 20      // 低于此 = 敌对：一句攻击直接怼人模式火力全开
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PEOPLE = 800; // 账本容量上限，防群里几百号人无限膨胀

/** 把 config.json 的 socialV2.affinity 合到默认值上，非法值回落默认。 */
export function resolveAffinityConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.affinity) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== false,
    base: num(raw.base, AFFINITY_DEFAULTS.base, 0, 100),
    attackPenalty: num(raw.attackPenalty, AFFINITY_DEFAULTS.attackPenalty, 1, 100),
    dirtyPenalty: num(raw.dirtyPenalty, AFFINITY_DEFAULTS.dirtyPenalty, 1, 100),
    kindGain: num(raw.kindGain, AFFINITY_DEFAULTS.kindGain, 1, 50),
    kindDailyCap: num(raw.kindDailyCap, AFFINITY_DEFAULTS.kindDailyCap, 1, 100),
    driftPerDay: num(raw.driftPerDay, AFFINITY_DEFAULTS.driftPerDay, 0, 20),
    minScore: num(raw.minScore, AFFINITY_DEFAULTS.minScore, -100, 0),
    warmPerHour: num(raw.warmPerHour, AFFINITY_DEFAULTS.warmPerHour, 0.1, 100),
    coolPerHour: num(raw.coolPerHour, AFFINITY_DEFAULTS.coolPerHour, 0.1, 100),
    wary: num(raw.wary, AFFINITY_DEFAULTS.wary, 0, 100),
    hostile: num(raw.hostile, AFFINITY_DEFAULTS.hostile, 0, 100)
  };
}

// ── 哄/夸召回（宽松词表，见约束 1）────────────────────────────────────────
// 两类：道歉认错（他知道自己过了）、好感表达（夸她/谢她/想陪她）。
// 刻意不含"喜欢"的单字"喜"、"爱"这种高危泛词——"我爱吃这个"不是在哄她。
export const KINDNESS_TYPES = Object.freeze([
  {
    name: 'apology',
    label: '道歉认错',
    keys: ['对不起', '抱歉', '我的错', '是我不好', '是我不对', '怪我', '错怪', '不该那么说', '不该这么说', '说错话', '别生气', '别气', '消消气', '原谅', '逗你玩', '开玩笑的', '跟你道歉', '给你道歉', '我错了']
  },
  {
    name: 'praise',
    label: '夸她/谢她/亲近',
    keys: ['夸夸', '真可爱', '好可爱', '可爱死了', '真棒', '好棒', '最棒', '真厉害', '好厉害', '真聪明', '好聪明', '聪明伶俐', '温柔', '喜欢你', '想你', '陪你', '有你在', '多亏你', '谢谢你', '辛苦了', '好样的', '摸摸头', '摸头', '抱抱', '拍拍', '给你带', '请你吃', '给你买', '红包给你']
  }
]);

const KINDNESS_NORMALIZED = KINDNESS_TYPES.map((t) => ({
  ...t,
  keys: Array.from(new Set(t.keys)).map((k) => k.toLowerCase())
}));

/**
 * 判断一段文本像不像在哄她（道歉/夸/谢）。
 * 只做召回不做定罪——调用方必须先用 classifyMessage 挡掉"同时像攻击"的消息。
 * @returns {{ kinds: string[], hitWords: string[] }}
 */
export function detectKindness(text) {
  const s = String(text ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/@\S+/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!s) return { kinds: [], hitWords: [] };
  const kinds = [];
  const hitWords = [];
  for (const t of KINDNESS_NORMALIZED) {
    for (const k of t.keys) {
      if (s.includes(k)) {
        kinds.push(t.name);
        hitWords.push(k);
        break;
      }
    }
  }
  return { kinds, hitWords };
}

/**
 * 一条消息的账本定性：攻击优先于哄（约束 1）。
 * 群聊指向门槛由调用方处理（bridge 里与 roast 共用同一套指向词）。
 * @returns {{ attack: boolean, dirty: boolean, types: string[], kind: boolean, kindKinds: string[], kindWords: string[] }}
 */
export function classifyMessage(text) {
  const hit = detectRoast(text);
  if (hit.types.length) {
    return {
      attack: true,
      dirty: hit.types.includes('dirty'),
      types: hit.types,
      kind: false,
      kindKinds: [],
      kindWords: []
    };
  }
  const kind = detectKindness(text);
  return {
    attack: false,
    dirty: false,
    types: [],
    kind: kind.kinds.length > 0,
    kindKinds: kind.kinds,
    kindWords: kind.hitWords
  };
}

// ── 记录本体 ───────────────────────────────────────────────────────────────
//
// {
//   score: 60,             // 0~100 目标值（被骂/被哄立即记账）
//   display: 60,           // 0~100 平滑当前值（逐步向 score 收敛，面板/情绪读这个）
//   displayAt: ts,         // 上次平滑推进的时间
//   lastTouch: ts,         // 最近一次有账目变动的时间（自然回落的起点）
//   lastAttack: ts,        // 最近一次挨他骂
//   lastKind: ts,          // 最近一次被哄
//   attackTotal: 0,        // 累计攻击条数（他骂过多少回，一眼看清）
//   kindTotal: 0,          // 累计被哄条数
//   dayGain: { date: 'YYYY-MM-DD', gain: 0 } // 今日已靠哄回的血（每日上限用）
// }
//
// ── 逐步升温/降温（2026-11-17 老大要的「细节」）────────────────────────────
// score 是账（离散事件立刻改），display 是读出值（每小时最多 warm/cool 分向 score 爬）。
// 这样"夸一句 +2"不会瞬间跳完，而是几小时内一点点涨；骂同理，降温更慢。
// 两类流水都记：target（被夸/被骂改了目标）与 display（平滑推进），见 onChange。

function todayKey(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function newRecord(base, now) {
  return { score: base, display: base, displayAt: now, lastTouch: now, lastAttack: 0, lastKind: 0, attackTotal: 0, kindTotal: 0, dayGain: { date: todayKey(now), gain: 0 } };
}

/**
 * 平滑推进：把 display 按小时限速向 score 收敛。
 * 升温慢（warmPerHour）、降温更慢（coolPerHour）——「慢慢哄好、记仇更久」。
 * @returns {{from:number,to:number,target:number}|null} 有实质变化才返回
 */
function settleDisplay(rec, acfg, now = Date.now()) {
  const target = Number(rec.score);
  if (!Number.isFinite(target)) return null;
  // 老账本没有 display：首次只读初始化，不记流水（避免升级那一刻刷一堆）
  if (!Number.isFinite(Number(rec.display))) {
    rec.display = target;
    rec.displayAt = now;
    return null;
  }
  const from = Number(rec.display);
  const hours = Math.max(0, (now - Number(rec.displayAt || now)) / 3600_000);
  const diff = target - from;
  if (hours <= 0 || Math.abs(diff) < 0.05) return null;
  const rate = diff > 0 ? acfg.warmPerHour : acfg.coolPerHour;
  const step = Math.min(Math.abs(diff), Math.max(0, rate) * hours);
  if (step < 0.05) return null;
  const to = Math.round((from + Math.sign(diff) * step) * 10) / 10;
  rec.display = to;
  rec.displayAt = now;
  return { from: Math.round(from * 10) / 10, to, target: Math.round(target * 10) / 10 };
}

/** 自然回落：低于基线、且有一段时间没动静 → 每天回 driftPerDay，最多回到基线。 */
function applyDrift(rec, acfg, now) {
  if (!Number.isFinite(rec.score) || rec.score >= acfg.base || acfg.driftPerDay <= 0) return;
  const days = Math.floor(Math.max(0, now - Number(rec.lastTouch || now)) / DAY_MS);
  if (days < 1) return;
  const gain = Math.min(acfg.base - rec.score, Math.floor(days * acfg.driftPerDay));
  if (gain > 0) rec.score += gain;
}

/**
 * 记一条攻击。返回实际扣了多少（供日志）。
 */
export function applyAttack(rec, { dirty = false } = {}, acfg, now = Date.now()) {
  applyDrift(rec, acfg, now);
  const penalty = dirty ? acfg.dirtyPenalty : acfg.attackPenalty;
  const before = rec.score;
  // 2026-11-19 负值域：允许掉到 minScore（默认 -60），恨有深浅。
  const floor = Number.isFinite(Number(acfg.minScore)) ? Number(acfg.minScore) : 0;
  rec.score = Math.max(floor, rec.score - penalty);
  rec.attackTotal = (rec.attackTotal || 0) + 1;
  rec.lastAttack = now;
  rec.lastTouch = now;
  return before - rec.score;
}

/**
 * 记一条哄。受每日上限与 100 封顶约束，返回实际加了多少（0 = 今天哄不动了）。
 */
export function applyKindness(rec, acfg, now = Date.now()) {
  applyDrift(rec, acfg, now);
  rec.kindTotal = (rec.kindTotal || 0) + 1;
  rec.lastKind = now;
  rec.lastTouch = now;
  const today = todayKey(now);
  if (!rec.dayGain || rec.dayGain.date !== today) rec.dayGain = { date: today, gain: 0 };
  const allowance = Math.min(acfg.kindDailyCap - rec.dayGain.gain, 100 - rec.score, acfg.kindGain);
  if (allowance <= 0) return 0;
  rec.score += allowance;
  rec.dayGain.gain += allowance;
  return allowance;
}

/** 怼人模式档位下限：警惕提前一档，敌对直接火力全开（isOwner 永远走不到这）。 */
export function tierFloorForAffinity(score, acfg) {
  if (!Number.isFinite(score)) return 0;
  if (score < acfg.hostile) return 2;
  if (score < acfg.wary) return 1;
  return 0;
}

// ── 持久化：独立文件 state/affinity.json（约束 3）─────────────────────────

export function createAffinityStore(filePath, { log = () => {}, onChange = () => {} } = {}) {
  let cache = null;
  let loaded = false;

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.people && typeof parsed.people === 'object') {
          cache = { version: 1, people: parsed.people };
          return cache;
        }
      }
    } catch (error) {
      log(`[好感] 账本读取失败，按新账本处理：${error?.message ?? error}`);
    }
    cache = { version: 1, people: {} };
    return cache;
  }

  function save() {
    if (!cache) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log(`[好感] 账本写入失败：${error?.message ?? error}`);
    }
  }

  function identityOf(key, sender) {
    return `${String(key || '?')}::${String(sender || '未知')}`;
  }

  function person(key, sender, acfg, now = Date.now()) {
    const store = load();
    const id = identityOf(key, sender);
    let rec = store.people[id];
    if (!rec || !Number.isFinite(rec.score)) {
      rec = newRecord(acfg.base, now);
      store.people[id] = rec;
    }
    // 容量护栏：只在此人已有账目时顺带清理，避免每次读都全量扫。
    const ids = Object.keys(store.people);
    if (ids.length > MAX_PEOPLE) {
      ids.sort((a, b) => (store.people[a].lastTouch || 0) - (store.people[b].lastTouch || 0));
      for (const old of ids.slice(0, ids.length - MAX_PEOPLE)) delete store.people[old];
    }
    return { rec, save };
  }

  /** 统一发流水：type=target（事件改目标）/ display（平滑推进）。异常一律吞，不连累账本。 */
  function emit(key, sender, type, from, to, cause, now) {
    try {
      onChange({ at: now, key: String(key || ''), sender: String(sender || ''), type,
        from: Math.round(from * 10) / 10, to: Math.round(to * 10) / 10, cause: String(cause || '') });
    } catch {}
  }

  return {
    /** 目标值（只读，不落盘；顺带做自然回落）。既有调用方保持不变。 */
    scoreOf(key, sender, acfg, now = Date.now()) {
      const store = load();
      const rec = store.people[identityOf(key, sender)];
      if (!rec) return null; // 从没打过交道的人没有分数——让 buildRoastNudge 走原逻辑
      applyDrift(rec, acfg, now);
      return rec.score;
    },
    /** 平滑当前值：读时推进一次并落盘（限速 warm/cool 每小时），面板/情绪读这个。 */
    displayOf(key, sender, acfg, now = Date.now()) {
      const store = load();
      const rec = store.people[identityOf(key, sender)];
      if (!rec) return null;
      applyDrift(rec, acfg, now);
      const moved = settleDisplay(rec, acfg, now);
      save();
      if (moved) emit(key, sender, 'display', moved.from, moved.to, 'settle', now);
      return rec.display;
    },
    /** 批量推进所有有账目的人（巡检调用，避免只在读某人时他才走）。 */
    settleAll(acfg, now = Date.now()) {
      const store = load();
      const changed = [];
      for (const [id, rec] of Object.entries(store.people)) {
        const sep = id.indexOf('::');
        const key = sep < 0 ? '' : id.slice(0, sep);
        const sender = sep < 0 ? id : id.slice(sep + 2);
        const moved = settleDisplay(rec, acfg, now);
        if (moved) {
          emit(key, sender, 'display', moved.from, moved.to, 'settle', now);
          changed.push({ key, sender, ...moved });
        }
      }
      if (changed.length) save();
      return changed;
    },
    /** 记攻击，返回 {delta, score}。score=目标值；display 留给 settle 慢慢降。 */
    recordAttack(key, sender, { dirty = false } = {}, acfg, now = Date.now()) {
      const { rec, save } = person(key, sender, acfg, now);
      const before = rec.score;
      const delta = -applyAttack(rec, { dirty }, acfg, now);
      save();
      emit(key, sender, 'target', before, rec.score, dirty ? 'attack-dirty' : 'attack', now);
      return { delta, score: rec.score };
    },
    /** 记哄，返回 {delta, score, capped:bool}。display 留给 settle 慢慢升。 */
    recordKindness(key, sender, acfg, now = Date.now()) {
      const { rec, save } = person(key, sender, acfg, now);
      const before = rec.score;
      const gain = applyKindness(rec, acfg, now);
      save();
      if (gain) emit(key, sender, 'target', before, rec.score, 'kind', now);
      return { delta: gain, score: rec.score, capped: gain < acfg.kindGain };
    },
    snapshot() {
      return JSON.parse(JSON.stringify(load()));
    }
  };
}

// ── 记仇提示（低好感的人开口时，提醒她账还记着）───────────────────────────
//
// 只在「这个人正跟说话且好感低于警惕线」时注入，几十个字，零成本按需。
// 提示写的是态度不是台词：可以正常搭理，但别热络；哄可以收，但别一句翻篇。
export function buildGrudgeNudge({ sender, score, acfg } = {}) {
  if (!acfg?.enabled || !Number.isFinite(score)) return '';
  if (score >= acfg.wary) return '';
  const lines = [];
  lines.push(`【你对这人印象不好】「${sender}」的好感度只有 ${Math.round(score)}/100——他之前骂过你，这笔账你还记着。`);
  lines.push('可以正常搭理，但别热络：不用主动找话题，语气平平的就行。他要是认真道歉、好好哄你，你可以一点点消气——但不是这一句就翻篇，得他自己攒。');
  if (score < acfg.hostile) {
    lines.push('他要是再开口损你，不用等第二句，直接怼——怼人规矩不变：不带脏字，不碰家人长相。');
  }
  return lines.join('\n') + '\n\n';
}

// 供测试/排查用
export function affinityCatalog() {
  return {
    kindnessTypes: KINDNESS_TYPES.map((t) => ({ name: t.name, label: t.label, keys: t.keys.length })),
    defaults: { ...AFFINITY_DEFAULTS }
  };
}
