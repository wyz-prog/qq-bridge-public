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
import { detectRoast, ROAST_TYPES } from '../roast-lib.js';

// ── 参数（config.json socialV2.affinity 可覆盖，未配置走这里）──────────────
export const AFFINITY_DEFAULTS = Object.freeze({
  enabled: true,
  base: 60,        // 初始好感 / 自然回落的目标线
  attackPenalty: 14, // 每条攻击消息扣多少
  dirtyPenalty: 26,  // 脏话类攻击扣多少（更重）
  kindGain: 2,     // 每条哄/夸回多少血
  kindDailyCap: 6, // 每人每天靠哄最多回多少 —— 「慢慢哄好」就是这条
  nurtureDailyCap: 3, // 2026-12-01：守约/关心/有趣等非夸正信号，每天最多涨这么多（防刷分）
  driftPerDay: 1,  // 低于基线时每天自然回多少（不哄也会慢慢淡，但很慢）
  minScore: -60,   // 2026-11-19：好感下限（负值域）——恨有深浅，不再所有敌人都挤在 0 分
  warmPerHour: 6,  // 2026-11-17：平滑升温上限（被哄后 display 每小时最多爬多少）
  coolPerHour: 4,  // 2026-11-17：平滑降温上限（挨骂后 display 每小时最多跌多少，比升温慢）
  wary: 40,        // 低于此 = 警惕：怼人档位提前一档 + 记仇提示注入
  hostile: 20      // 低于此 = 敌对：一句攻击直接怼人模式火力全开
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PEOPLE = 800; // 账本容量上限（防群里几百号人无限膨胀）；**不是**「只留前十」——
// 2026-11-27 老大口径：账本全量保留，只在展示层截前十。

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
    nurtureDailyCap: num(raw.nurtureDailyCap, AFFINITY_DEFAULTS.nurtureDailyCap, 0, 20),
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

// ── 冲突词表（2026-11-26）─────────────────────────────────────────────────
// 同一个词既在夸词表、又在骂词表里出现过。实证：「好样的」两边都有——
// 按旧规则「攻击优先」，用户夸一句「好样的」会被扣 14 分（夸了反而被记恨）。
// 修法：命中冲突词时判**中性**，两边都不记账。宁可漏记，不可误记。
const ROAST_KEYS_ALL = new Set(ROAST_TYPES.flatMap((t) => t.keys || []).map((k) => String(k).toLowerCase()));
export const CONFLICT_WORDS = Object.freeze(
  Array.from(new Set(KINDNESS_TYPES.flatMap((t) => t.keys).map((k) => String(k).toLowerCase())))
    .filter((k) => ROAST_KEYS_ALL.has(k))
);

// ── 打闹标记（2026-11-26）─────────────────────────────────────────────────
// 明说是开玩笑/逗你玩 → 不是骂她，不扣分（脏话不豁免）。
// 「别生气/别气」这类安抚语在 KINDNESS 里已有，这里只取明确表示玩笑的。
export const PLAYFUL_MARKERS = /(开玩笑|逗你|闹着玩|玩一下|打趣)/;

// ── 硬攻击词（2026-12-01）──────────────────────────────────────────────────
// 只有这些词才配「自动扣分」，其余弱词一律只留痕（见 classifyMessage 的软攻击分支）。
// 依据：2026-11-27~30 群（群号略）共 53 条记账，48 条是「你敢掀吗」「轮得到你」
// 「胖团子记账了」「谁骂你了」这类鲸鱼语斗嘴，每条硬扣 14 分，把鱼Q~ 打到 -46、
// 林雨汐打到 -60 下限 —— 全是好人。错扣的代价远大于漏扣。
// 2026-12-01：明确驱赶（滚 / 滚开 / 滚蛋 / 滚吧）划进硬攻击。
// 12-01 的软攻击政策是给「挑衅 / 阴阳 / 嫌 / 装 / 胖」这类斗嘴弱词留的余地；
// 指名让人滚是直接赶人走，不是玩笑，`isHardAttack` 必须认，否则会被当成 softAttack
// 一路放过（情绪层只剩「被逗」，好感账也不记）。
export const HARD_ATTACK_RE = /(废物|垃圾|脑残|弱智|智障|白痴|蠢货|蠢猪|去死|恶心|烂货|贱人|滚出去|滚开|滚蛋|滚吧|滚远|赶紧滚|滚(?=[，,。.!！～~…\s]|$)|卸载|拉黑|屏蔽|没人要|没人用|下等|原始人)/;

/** 命中硬攻击词（人身侮辱级别），不管什么语境都记账。 */
export function isHardAttack(text) {
  return HARD_ATTACK_RE.test(String(text ?? ''));
}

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
/** 判定用的归一化：剥 CQ 码与 @、去空白、小写（与 detectKindness 同一口径）。 */
function normalizeForAffinity(text) {
  return String(text ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/@\S+/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function classifyMessage(text) {
  const hit = detectRoast(text);
  const kind = detectKindness(text);
  // 冲突词（2026-11-26）：同一个词既像夸又像骂（例：「好样的」）→ 判中性，两边都不记。
  // 按**文本里是否出现该词**判，不看两边谁命中——弱词无指向时压根不会命中攻击侧，
  // 若只看命中，「好样的」会掉回夸分支（+2），而它同样可能是阴阳怪气。
  if (CONFLICT_WORDS.some((w) => normalizeForAffinity(text).includes(w))) {
    return { attack: false, dirty: false, types: [], kind: false, kindKinds: [], kindWords: [], conflict: true };
  }
  if (hit.types.length) {
    // 打闹否决（2026-11-26）：明说开玩笑 → 不当骂她。脏话不豁免（「你个傻逼开玩笑」照样骂）。
    if (!hit.types.includes('dirty') && PLAYFUL_MARKERS.test(String(text || ''))) {
      return { attack: false, dirty: false, types: [], kind: false, kindKinds: [], kindWords: [], playful: true };
    }
    // 软攻击（2026-12-01）：非脏话、非人身侮辱硬词 → 只留痕，不改好感账。
    // 好感账是无人复核的自动扣分，弱词（挑衅/阴阳/嫌/装/胖）在熟悉的群里绝大多数是斗嘴；
    // 真正要记的仇由 dirty 与 HARD_ATTACK_RE 兜住，连珠炮式的骂仍会逐条落在流水里。
    if (!hit.types.includes('dirty') && !isHardAttack(text)) {
      return {
        attack: false,
        dirty: false,
        softAttack: true,
        types: hit.types,
        attackWords: hit.hitWords,
        kind: false,
        kindKinds: [],
        kindWords: []
      };
    }
    return {
      attack: true,
      dirty: hit.types.includes('dirty'),
      types: hit.types,
      attackWords: hit.hitWords,   // 2026-11-26：流水要能说清「凭什么扣」——记下命中的词
      kind: false,
      kindKinds: [],
      kindWords: []
    };
  }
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
  // lastSeen＝最近一次**说话**的时间（不管有没有被夸被骂）；
  // lastTouch＝最近一次**记账**的时间。排名用 lastSeen（更贴近"还活跃"）。
  return { score: base, display: base, displayAt: now, lastTouch: now, lastSeen: now, lastAttack: 0, lastKind: 0, attackTotal: 0, kindTotal: 0, dayGain: { date: todayKey(now), gain: 0 } };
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
  // 2026-11-26：最小步长 0.05 → 0.5。0.1 分的平滑推进也会写一条流水，
  // 实测 500 行流水里 485 行是这种噪声，真账（被夸/被骂）被冲掉 → 面板看不到账。
  if (step < 0.5) return null;
  const to = Math.round((from + Math.sign(diff) * step) * 10) / 10;
  rec.display = to;
  rec.displayAt = now;
  return { from: Math.round(from * 10) / 10, to, target: Math.round(target * 10) / 10 };
}

/**
 * 自然回落：低于基线、且有一段时间没动静 → 每天回 driftPerDay，最多回到基线。
 *
 * 2026-11-26 修根因（漂移重复计入）：原来这里只加不减、锚点 lastTouch 不动，
 * 于是**每读一次账就重复加一次漂移**——衣衣 -30 被读 32 次后自己爬回 2 分，
 * 竹家的大肥鱼 41→60，「记仇」的债在后台悄悄蒸发，而且流水里一条记录都没有
 * （漂移不发事件），查账时看起来像凭空消失。
 * 现在漂移按**天**结算：锚点取 driftAt 与 lastTouch 的较晚者（防止事件后回补旧天数），
 * 结算完把已过的整天消费掉（driftAt 前移），下次读只算新增的天。
 */
function applyDrift(rec, acfg, now) {
  if (!Number.isFinite(rec.score) || rec.score >= acfg.base || acfg.driftPerDay <= 0) return;
  const last = Number(rec.lastTouch || 0);
  const anchor = Math.max(Number(rec.driftAt || 0), last);
  const days = Math.floor(Math.max(0, now - anchor) / DAY_MS);
  if (days < 1) return;
  const gain = Math.min(acfg.base - rec.score, Math.floor(days * acfg.driftPerDay));
  if (gain > 0) rec.score += gain;
  rec.driftAt = anchor + days * DAY_MS;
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

/**
 * 记一条「非夸正信号」（信任 / 尊重 / 兴奋 / 投入）——2026-12-01。
 * 旧账只有「被夸 +2 / 被骂 −14」两件事，天天守约、主动关心、聊天有梗的人永远没份，
 * 这正是「判定太单一」的根因。本函数让这些行为也慢慢涨好感，但与哄分开限流：
 * 每条 +1，每天最多 nurtureDailyCap（默认 3），与 kindDailyCap 不互占。
 * 攻击类消息不进这里（调用方已挡）；分数封顶 100。
 */
export function applyNurture(rec, acfg, now = Date.now()) {
  applyDrift(rec, acfg, now);
  const today = todayKey(now);
  if (!rec.nurtureDay || rec.nurtureDay.date !== today) rec.nurtureDay = { date: today, gain: 0 };
  const cap = Math.max(0, Math.floor(Number(acfg.nurtureDailyCap)) || 0);
  const allowance = Math.min(cap - rec.nurtureDay.gain, 100 - rec.score, 1);
  if (allowance <= 0) return 0;
  rec.score += allowance;
  rec.nurtureDay.gain += allowance;
  rec.nurtureTotal = (rec.nurtureTotal || 0) + 1;
  rec.lastTouch = now;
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

/**
 * 展示层排序（2026-11-27 老大拍板：**只显示前十，账本全量保留**）。
 *
 * 截断只发生在这里——存储层不裁、不删，谁都还能查到完整账。
 * 排名：好感分 desc → 最近说话时间 desc（同分时，最近还说话的排前面）。
 * @returns {{top:object[], total:number}} top=前 N 条，total=账本总人数
 */
export function rankAffinityRows(rows = [], limit = 10) {
  const list = (Array.isArray(rows) ? rows : []).slice();
  // 2026-12-01 老大口径：有变动优先——静止的 60 分不该一直霸榜。
  // lastTouch=最近一次真实记账（夸/骂/守约/关心），用它当第一排序键；
  // 同变动时间再按分数、最近说话时间排。
  list.sort((a, b) => (Number(b.lastTouch || 0) - Number(a.lastTouch || 0))
    || (Number(b.score) || 0) - (Number(a.score) || 0)
    || (Number(b.lastSeen || 0) - Number(a.lastSeen || 0)));
  const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 10;
  return { top: list.slice(0, n), total: list.length };
}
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
    // 容量护栏（800 人上限，防群里几百号人无限膨胀）——只是防膨胀，不是「只留前十」。
    // 2026-11-27 老大口径：账本全量保留，前十只在展示层截。
    const ids = Object.keys(store.people);
    if (ids.length > MAX_PEOPLE) {
      ids.sort((a, b) => (store.people[a].lastTouch || 0) - (store.people[b].lastTouch || 0));
      for (const old of ids.slice(0, ids.length - MAX_PEOPLE)) delete store.people[old];
    }
    return { rec, save };
  }

  /** 统一发流水：type=target（事件改目标）/ display（平滑推进）。异常一律吞，不连累账本。 */
  function emit(key, sender, type, from, to, cause, now, extra = {}) {
    try {
      onChange({ at: now, key: String(key || ''), sender: String(sender || ''), type,
        from: Math.round(from * 10) / 10, to: Math.round(to * 10) / 10, cause: String(cause || ''),
        ...(extra || {}) });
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
    recordAttack(key, sender, { dirty = false, reason = '', snippet = '' } = {}, acfg, now = Date.now()) {
      const { rec, save } = person(key, sender, acfg, now);
      const before = rec.score;
      const delta = -applyAttack(rec, { dirty }, acfg, now);
      save();
      emit(key, sender, 'target', before, rec.score, dirty ? 'attack-dirty' : 'attack', now,
        { reason: String(reason || ''), snippet: String(snippet || '') });
      return { delta, score: rec.score };
    },
    /** 记哄，返回 {delta, score, capped:bool}。display 留给 settle 慢慢升。 */
    recordKindness(key, sender, acfg, now = Date.now(), extra = {}) {
      const { rec, save } = person(key, sender, acfg, now);
      const before = rec.score;
      const gain = applyKindness(rec, acfg, now);
      save();
      if (gain) emit(key, sender, 'target', before, rec.score, 'kind', now, extra);
      return { delta: gain, score: rec.score, capped: gain < acfg.kindGain };
    },
    /** 记非夸正信号（信任/尊重/兴奋/投入）。返回 {delta, score}；display 仍走 settle 慢慢升。 */
    recordNurture(key, sender, acfg, now = Date.now(), extra = {}) {
      const { rec, save } = person(key, sender, acfg, now);
      const before = rec.score;
      const gain = applyNurture(rec, acfg, now);
      save();
      if (gain) emit(key, sender, 'target', before, rec.score, 'nurture', now, extra);
      return { delta: gain, score: rec.score };
    },
    /**
     * 记一次「他开口了」（不加分、不改分）。
     * 只更新**已有**记录的 lastSeen——没有账目的人不新建记录，
     * 否则账本会被每个路过的群友填满，前十就失去意义。
     */
    markSeen(key, sender, now = Date.now()) {
      const store = load();
      const rec = store.people[identityOf(key, sender)];
      if (!rec) return false;
      rec.lastSeen = now;
      save();
      return true;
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
