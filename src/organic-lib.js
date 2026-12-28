/**
 * organic-lib.js — 「像活人」的非情绪驱动层（2026-11-20）
 *
 * ── 做什么 ─────────────────────────────────────────────────────────────
 * expression-guard 管「有情绪时怎么说」；这里补的是**没有特定情绪、但真人也会有的
 * 三种有机反应**，全部来自社区对标（mezzwynn/Understudy 的 topic fatigue /
 * late replies / DAILY_VARIANCE）：
 *   ① 话题疲劳：同一件事被翻来覆去说，真人会吐槽或岔开，不会一直原样接；
 *   ② 迟到承认：隔了一阵才回，真人会自然带一句刚才干嘛了，不会当没事人；
 *   ③ 每日心情底色：每天有个轻状态（今天懒洋洋/精神好/走神），破"恒定温度"。
 *
 * ── 三条纪律（照 expression-guard，别破）───────────────────────────────
 * 1. 纯函数、零 IO、可单测。不写任何情绪/关系账本——账本归 emotion-people，
 *    在这里叠数值就是双账本（技能库 qq-bridge-persona 的坑）。只在 prompt 层加一句。
 * 2. 只给做法，不给情绪标签。不写「你在抱怨/你今天不开心」。
 * 3. 克制 + 可关。每项都能单独关；默认只 owner 私聊注入（调用方把关）；
 *    每日底色在"她此刻真有情绪"时自动让位，绝不出现"明明难过却说今天精神好"。
 */

/** 连续 N 条对方消息都含同一个 3 字串才算话题疲劳。3 字够具体，不会把「我知道」当话题。 */
const STOP_TRI = new Set([
  '我知道', '我觉得', '我想说', '我觉得', '是不是', '有没有', '为什么', '怎么办',
  '这个事', '那个事', '不知道', '告诉你', '你说呢', '是吗', '对吧', '怎么了'
]);

/** 轻底色。只是"今天的温度"，不是情绪——所以措辞里都写明别盖过真实心情。 */
const DEFAULT_MOODS = Object.freeze([
  '【今天的状态】今天你有点懒洋洋的，做什么都慢半拍——只是个底色，聊天时自然带着，别反复挂在嘴上，也别让它盖过此刻真正想说的话。',
  '【今天的状态】今天你精神头不错，看什么都顺眼——只是个底色，别演成一直傻乐，该认真时照样认真。',
  '【今天的状态】今天你有点走神，容易发呆——只是个底色，别把它当成对他有意见，聊天时自然带着就行。'
]);

import { numOrDefault as num } from './shared-utils.js';
export const ORGANIC_DEFAULTS = Object.freeze({
  enabled: true,
  // 话题疲劳
  topicFatigue: true,
  topicFatigueRounds: 4,
  topicFatigueTail: '【这话题翻来覆去好几轮了】别再原样接一遍：可以轻轻点一句「这个你都说好几遍啦」，也可以自然岔到别的。别说教、别不耐烦，就是有点好笑地提一下。',
  // 迟到承认
  lateReply: true,
  lateReplyMinMs: 5400000,   // 90 分钟起
  lateReplyMaxMs: 21600000,  // 6 小时止：再久归 buildTimeSenseLine 的"旧账/默认不回"档，不叠加
  lateReplyTail: '【隔了一阵才回】这条隔了一阵子。开口前自然带一句你刚才忙什么就行（换个说法，别每次都「刚看到」）；一句带过，别解释一大段，也别当没发生过。',
  // 每日心情底色
  dailyMood: true,
  moodFlatMax: 25,           // 任一核心情绪 ≥ 此值就不叠底色（她此刻真有心情，别打架）
  dailyMoods: DEFAULT_MOODS
});



/** 取一条消息里连续 3 字的中文/字母数字串，当"话题指纹"。 */
function triGrams(text) {
  const s = String(text ?? '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  const out = new Set();
  for (let i = 0; i + 3 <= s.length; i++) {
    const g = s.slice(i, i + 3);
    if (!STOP_TRI.has(g)) out.add(g);
  }
  return out;
}

/** 数组的集合交集；空数组返回空集。 */
function intersectAll(sets) {
  if (!sets.length) return new Set();
  let acc = new Set(sets[0]);
  for (let i = 1; i < sets.length; i++) {
    const next = new Set();
    for (const x of acc) if (sets[i].has(x)) next.add(x);
    acc = next;
    if (!acc.size) break;
  }
  return acc;
}

/**
 * ① 话题疲劳：最近连续 rounds 条**对方**消息里存在公共话题指纹 → 触发。
 * 只认对方反复说，不碰模型自己的复读（那个有 repeat-guard 管，两套别打架）。
 * 短消息（<4 字）不算话题，避免「嗯嗯/哈哈」把窗口凑满。
 */
export function topicFatigueLine(messages, opts = {}) {
  const cfg = { ...ORGANIC_DEFAULTS, ...opts };
  if (cfg.enabled === false || cfg.topicFatigue === false) return '';
  const rounds = Math.max(2, Math.floor(num(cfg.topicFatigueRounds, 4)));
  const incoming = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我')
    .filter((m) => String(m.plain ?? m.text ?? '').replace(/\s/g, '').length >= 4)
    .slice(-(rounds + 2));
  if (incoming.length < rounds) return '';
  const grams = incoming.map((m) => triGrams(m.plain ?? m.text ?? ''));
  for (let i = 0; i + rounds <= grams.length; i++) {
    if (intersectAll(grams.slice(i, i + rounds)).size > 0) {
      return String(cfg.topicFatigueTail || '').trim();
    }
  }
  return '';
}

/**
 * ② 迟到承认：最新一条对方消息的年龄落在 [min, max) 区间 → 触发。
 * 超过 max 交给 buildTimeSenseLine 的旧账档（那里已有"默认不回"），不重复叠加。
 */
export function lateReplyLine(messages, opts = {}) {
  const cfg = { ...ORGANIC_DEFAULTS, ...opts };
  if (cfg.enabled === false || cfg.lateReply === false) return '';
  const arr = Array.isArray(messages) ? messages : (messages ? [messages] : []);
  const newest = [...arr].reverse().find((m) => m && !m.isSelf && String(m.sender ?? '') !== '我');
  if (!newest) return '';
  // 线上 v2 消息条目用 at、v1 用 time；at 优先（与 wake-score 同口径，经验 11-04 第一条：只认一个会静默失效）
  const t = num(newest.at ?? newest.time, 0);
  if (!t) return '';
  const ageMs = Math.max(0, num(cfg.now, Date.now()) - t);
  if (ageMs < num(cfg.lateReplyMinMs, 5400000) || ageMs >= num(cfg.lateReplyMaxMs, 21600000)) return '';
  return String(cfg.lateReplyTail || '').trim();
}

/** 本地日期键 YYYY-MM-DD（测试可注入 now）。 */
function dateKeyOf(now, offsetMinutes = 0) {
  const d = new Date(num(now, Date.now()) + num(offsetMinutes, 0) * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 确定性 hash（djb2）：同一天同一会话永远得到同一底色，不随轮次乱跳。 */
function hashSeed(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** 核心情绪里只要有一条过线，就认为"她此刻真有心情"，每日底色让位。 */
const CORE_MOODS = ['sadness', 'anger', 'irritated', 'anxiety', 'disappointed', 'lonely'];
function hasStrongMood(effective, max) {
  if (!effective || typeof effective !== 'object') return false;
  return CORE_MOODS.some((k) => num(effective[k], 0) >= max);
}

/**
 * ③ 每日心情底色：日期 + 会话 key 做种子，稳定选一条轻底色。
 * 她此刻有情绪（sadness/anger 等过线）就不叠——避免"明明在难过却说今天精神好"。
 */
export function dailyMoodLine({ key = '', now, effective } = {}, opts = {}) {
  const cfg = { ...ORGANIC_DEFAULTS, ...opts };
  if (cfg.enabled === false || cfg.dailyMood === false) return '';
  if (hasStrongMood(effective, num(cfg.moodFlatMax, 25))) return '';
  const moods = Array.isArray(cfg.dailyMoods) ? cfg.dailyMoods : DEFAULT_MOODS;
  if (!moods.length) return '';
  const seed = `${dateKeyOf(now, cfg.timezoneOffsetMinutes)}|${String(key ?? '')}`;
  const pick = moods[hashSeed(seed) % moods.length];
  return String(pick || '').trim();
}

/** 一次算全：返回按注入顺序排好的行（空串已滤掉）。顺序：话题疲劳 → 迟到承认 → 每日底色。 */
export function buildOrganicLines({ messages, key, now, effective, cfg } = {}) {
  const c = { ...ORGANIC_DEFAULTS, ...(cfg ?? {}), now };
  const out = [];
  const tf = topicFatigueLine(messages, c);
  if (tf) out.push(tf);
  const lr = lateReplyLine(messages, c);
  if (lr) out.push(lr);
  const dm = dailyMoodLine({ key, now, effective }, c);
  if (dm) out.push(dm);
  return out;
}

/** 供控制台/排查：当前配置与默认文案。 */
export function organicCatalog(opts = {}) {
  return { defaults: { ...ORGANIC_DEFAULTS, ...(opts ?? {}) } };
}
