/**
 * 群聊日预算（按自然日统计群聊会话的模型花费，并给出降频档位）。
 *
 * 为什么需要它：群聊和私聊的成本结构完全不同。私聊一天也就一两块，但一个热闹的群
 * 会让 AI 频繁被唤醒，而**每一轮唤醒都是一次全量上下文计费**——省钱的关键是"少醒来"，
 * 不是"少说话"。所以这里产出的是「档位」，由上层翻译成唤醒频率与发言策略。
 *
 * 三个刻意的设计：
 *
 * 1. **只统计 `turn` 行，绝不累加 `base` 行。** token-usage.jsonl 里 `base` 是**累计快照**
 *    （同一会话每次启动都会追加一条，值越写越大），`turn` 才是逐轮明细。两者相加会把
 *    花费重复计入（实测会高估 8 倍），据此设预算必然误杀。
 *
 * 2. **按北京时间自然日切分**，不用 UTC、不用 24 小时滚动窗口。后者会让"昨天深夜的花费"
 *    一直拖到今天晚上才过期，用户看到的"今日已花"和他直觉不符。
 *
 * 3. **每行按它自己的时间点取价**。峰谷分时价差 2 倍（工作日 9-12 / 14-18），一天跨过
 *    高峰边界时如果用当前时刻的价去折算全天，误差会很大。
 *
 * 只用群聊会话（key 以 `group:` 开头）计入——私聊是用户自己找 AI 说话，不该被群聊预算限制。
 */

import fs from 'node:fs';
import { beijingParts, priceUsage, DEFAULT_PRICE_TABLE, ZERO_BUCKETS } from './model-prices.js';

const BEIJING_OFFSET_MINUTES = 8 * 60;

/** 该时刻所属北京时间自然日的 0 点（返回 UTC 毫秒）。 */
export function beijingDayStartMs(atMs) {
  const d = new Date(Number(atMs) + BEIJING_OFFSET_MINUTES * 60000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  return Date.UTC(y, m, day) - BEIJING_OFFSET_MINUTES * 60000;
}

/** 该时刻所属北京时间自然日，形如 2026-10-25。 */
export function beijingDayKey(atMs) {
  return beijingParts(atMs).date;
}

/**
 * 从 token-usage.jsonl 汇总「今日群聊花费」。
 *
 * 倒序扫描：从文件末尾往前读，一旦遇到早于今日 0 点的记录就停。账本是追加写的、按时间
 * 递增，所以今天的记录必然都在尾部——这样文件涨到几十万行也只需处理当天那一段。
 *
 * 返回 { ok, day, spentYuan, turns, buckets, model, estimated, error? }。
 * 任何异常都降级为 ok:false 而不是抛错：预算是护栏，不能因为账本读不出来就把群聊搞死。
 */
export function computeGroupSpend({
  file,
  now = Date.now(),
  model = 'deepseek-flash',
  table = DEFAULT_PRICE_TABLE,
  keyPrefix = 'group:'
} = {}) {
  const dayStart = beijingDayStartMs(now);
  const buckets = { ...ZERO_BUCKETS };
  let turns = 0;
  let estimated = false;
  // 2026-12-12：按计费性质分列（ADR-0032 收尾）。
  // 闸门口径**不变**（spentYuan 仍是总数，free/quota 四价为 0 所以天然不占钱），
  // 这里只是把"今天这点钱到底花在哪一类档上"分层，避免面板上出现
  // 「按量付费 3691 万 token / ¥0.000」这种自相矛盾的读数。
  const byBilling = {
    free: { turns: 0, tokens: 0, yuan: 0 },
    quota: { turns: 0, tokens: 0, yuan: 0 },
    metered: { turns: 0, tokens: 0, yuan: 0 },
    unknown: { turns: 0, tokens: 0, yuan: 0 }
  };

  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    // 文件还没建（刚装好/刚清空）是正常状态，不是错误。
    if (error?.code === 'ENOENT') {
      return { ok: true, day: beijingDayKey(now), spentYuan: 0, turns: 0, buckets, model, estimated: false, byBilling, empty: true };
    }
    return { ok: false, day: beijingDayKey(now), spentYuan: 0, turns: 0, buckets, model, estimated: false, byBilling, error: `读取用量账本失败：${error?.message ?? error}` };
  }

  // 单遍扫描：统计批次和折算金额一次做完。每行按它自己的时刻取价（峰谷不同价），
  // 不能拿当前时刻的价去折算全天——工作日 9-12 / 14-18 是 2 倍价，跨过边界误差很大。
  const lines = raw.split('\n');
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 123 /* { */) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.k !== 'turn') continue;
    const t = Number(row.t);
    if (!Number.isFinite(t)) continue;
    if (t < dayStart) break; // 再往前都是昨天及更早，而账本是按时间追加的
    if (!String(row.key ?? '').startsWith(keyPrefix)) continue;
    const b = row.b;
    if (!b || typeof b !== 'object') continue;
    for (const k of Object.keys(ZERO_BUCKETS)) {
      const v = Number(b[k]);
      if (Number.isFinite(v) && v > 0) buckets[k] += v;
    }
    const priced = priceUsage(b, { model: row.model || model, at: t, table, provider: row.provider });
    const yuan = priced?.cost?.total ?? 0;
    total += yuan;
    estimated = estimated || Boolean(priced?.rates?.estimated);
    const bill = priced?.rates?.billing || 'unknown';
    const slot = byBilling[bill] || byBilling.unknown;
    slot.turns += 1;
    slot.yuan += yuan;
    for (const k of Object.keys(b)) slot.tokens += Number(b[k]) || 0;
    turns += 1;
  }

  // 极旧账本可能只剩累计快照、没有逐轮行：按总量估一次，至少不是 0（并标记 estimated）。
  if (turns === 0) {
    const priced = priceUsage(buckets, { model, at: now, table });
    total = priced?.cost?.total ?? 0;
  }

  return {
    ok: true,
    day: beijingDayKey(now),
    spentYuan: round4(total),
    turns,
    buckets,
    model,
    estimated,
    byBilling
  };
}

function round4(n) {
  return Math.round(Number(n || 0) * 10000) / 10000;
}

/**
 * 五档。阈值按「消耗比例」而不是「剩余绝对值」——这样改 dailyYuan 时各档仍然合理。
 *
 * 档位含义（上层翻译成具体行为，这里只给名字和数字）：
 *   normal   正常参与
 *   watch    主动开口减半，回复更短
 *   save     不主动开口，只回 @/点名/直接提问
 *   critical 只回老大 @，其余潜水
 *   stop     当日群聊静默（硬闸门，发送被拒）
 */
export const BUDGET_TIERS = [
  { tier: 'stop', at: 1 },
  { tier: 'critical', at: 0.95 },
  { tier: 'save', at: 0.85 },
  { tier: 'watch', at: 0.7 },
  { tier: 'normal', at: 0 }
];

export function budgetTier(ratio) {
  const r = Number(ratio);
  if (!Number.isFinite(r)) return 'normal';
  for (const t of BUDGET_TIERS) {
    if (r >= t.at) return t.tier;
  }
  return 'normal';
}

/**
 * 把花费折算成可下发的一档状态。
 * 返回的字段刻意全是可以直接拼进提示词的原语（数字已取整），避免上层再算一遍算错。
 */
export function budgetState({ spentYuan = 0, dailyYuan = 3, turns = 0 } = {}) {
  const budget = Number(dailyYuan) > 0 ? Number(dailyYuan) : 3;
  const spent = Math.max(0, Number(spentYuan) || 0);
  const ratio = spent / budget;
  const tier = budgetTier(ratio);
  return {
    spentYuan: round4(spent),
    dailyYuan: round4(budget),
    remainingYuan: round4(Math.max(0, budget - spent)),
    percent: Math.round(ratio * 100),
    ratio,
    tier,
    turns
  };
}

/** 每个档位下应该怎么说话——正面、可执行，不说"不要"（与角色卡同一套写法纪律）。 */
export const TIER_GUIDANCE = {
  normal: '正常参与，该说话就说话。',
  watch: '主动开口的次数减半，一次只说一句，不追话题、不连发；别人没点你就不必接。',
  save: '只回 @你、点你名字、或直接问你的话，一轮只回一句短的；不主动开话题、不接闲聊、不发表情。',
  critical: '只回老大 @ 你的话，其他一律安静看着；必须回时一句话说完。',
  stop: '今天群聊额度已经用完，群里完全安静，不发言、不回应、不发表情；等明天零点自动恢复。'
};

/**
 * 档位 → 唤醒频率系数（真的打折，不是"劝"）。
 *
 * 为什么必须有这张表：`TIER_GUIDANCE` 只是把档位翻译成话术，模型遵不遵守是概率问题；
 * 而群聊成本发生在**被唤醒的那一刻**（一次唤醒 = 一次全量上下文计费，之后说几句几乎不涨价）。
 * 所以预算要真起作用，就得在「要不要叫醒它」这一步按档位打折——等它醒了再劝它少说，
 * 钱已经花掉了。
 *
 * 三列：
 *   probabilityFactor  群里正常聊天时偶发参与的概率（wakeConfig.triggers.probability）
 *   anyMessageFactor   「每条消息都唤醒」这条高消耗触发的系数（显式开了才会用到）
 *   proactiveFactor    主动冒泡（proactiveCheck）的概率系数
 *
 * **硬边界一律不打折**：@、叫名字、引用、直接提问、指定成员、拍一拍永远是 1.0。
 * 别人在找它的时候不理，比省几毛钱更伤；stop 档的唤醒由上层闸门整体拦掉，不靠这里。
 */
export const WAKE_THROTTLE = {
  normal: { probabilityFactor: 1, anyMessageFactor: 1, proactiveFactor: 1 },
  watch: { probabilityFactor: 0.6, anyMessageFactor: 0.6, proactiveFactor: 0.5 },
  save: { probabilityFactor: 0.25, anyMessageFactor: 0.25, proactiveFactor: 0.15 },
  critical: { probabilityFactor: 0.1, anyMessageFactor: 0.1, proactiveFactor: 0 },
  stop: { probabilityFactor: 0, anyMessageFactor: 0, proactiveFactor: 0 }
};

/** 取某档位的唤醒系数；未知档位按 normal（放行），绝不因为档位名拼错把群聊搞哑。 */
export function wakeThrottle(tier) {
  return WAKE_THROTTLE[tier] ?? WAKE_THROTTLE.normal;
}

/**
 * 生成注入提示词的预算块。
 *
 * 措辞上做了一件事：把「比例」放在前面、金额放在后面。因为模型更容易按"还剩多少比例"
 * 做连续决策（渐进降频），而绝对金额（¥0.42）本身不带方向感。
 */
export function describeGroupBudget(state, { error } = {}) {
  if (!state) return '';
  // 余额熔断（stopReason=balance）时整体换一套话术：这不是"今天的额度用完了"，
  // 而是账户真的没钱了，明天不会恢复。给模型错误预期会导致它第二天继续尝试发言。
  if (state.tier === 'stop' && state.stopReason === 'balance') {
    return [
      `【账户余额】已不足：剩 ¥${Number(state.balanceYuan ?? 0).toFixed(2)}，低于熔断线 ¥${Number(state.balanceThresholdYuan ?? 0).toFixed(2)}。`,
      '当前档位：stop。账本余额烧完前最后的保护——群里完全安静，不发言、不回应、不发表情。',
      '这不是每日额度，不会到零点自动恢复；要等老大充值后才恢复说话。别重试、别问为什么，安静待着就好。'
    ].join('\n');
  }
  const g = TIER_GUIDANCE[state.tier] ?? TIER_GUIDANCE.normal;
  const head = `【今日群聊额度】已花 ¥${state.spentYuan.toFixed(2)} / ¥${state.dailyYuan.toFixed(2)}（${state.percent}%，剩 ¥${state.remainingYuan.toFixed(2)}）`;
  const lines = [head, `当前档位：${state.tier}。${g}`];
  if (state.tier === 'stop') {
    lines.push('这条是硬限制：发群消息会被拒绝，别试。潜水即可。');
  } else if (state.tier === 'critical' || state.tier === 'save') {
    lines.push('想说话但额度不多了——先想清楚这句值不值，宁可不说。');
  }
  // 告诉它「你正被限流」，而不是让它以为群里没人说话。不给这句，它会把
  // 「这半小时一直没被叫醒」误判成「群很冷清」，然后下次醒来乱开话题。
  if (state.tier !== 'normal' && state.tier !== 'stop') {
    const th = wakeThrottle(state.tier);
    const fmt = (v) => (v > 0 ? `×${Math.round(v * 100) / 100}` : '关闭');
    lines.push(`唤醒频率已按档位下调：随机触发 ${fmt(th.probabilityFactor)}、每条消息唤醒 ${fmt(th.anyMessageFactor)}、主动冒泡 ${fmt(th.proactiveFactor)}；被 @/点名/提问不受影响。`);
  }
  if (error) lines.push(`（额度数据暂不可用：${error}，按正常档位行事）`);
  return lines.join('\n');
}

/**
 * 带 TTL 的读取器。桥接一轮里会多次问"现在什么档位"（唤醒、发送闸门、工具列表），
 * 每次都全量扫账本没必要；30 秒足够新鲜，又不会让一次爆发式发言把 CPU 打满。
 */
export function createGroupBudgetReader({
  file,
  model = 'deepseek-flash',
  table = DEFAULT_PRICE_TABLE,
  cacheMs = 30000,
  now = () => Date.now()
} = {}) {
  let cached = null;
  let cachedAt = 0;
  let cachedDay = '';

  return function read({ dailyYuan = 3, model: modelOverride } = {}) {
    const at = now();
    const day = beijingDayKey(at);
    const activeModel = modelOverride || model;
    // 换模型会让单价差好几倍（flash 与 pro 相差 4.5 倍），所以 model 变了必须重新算，
    // 不能吃旧缓存——否则切到 pro 后预算会被低估，档位形同虚设。
    if (cached && cachedDay === day && cached.model === activeModel && at - cachedAt < cacheMs) {
      return { ...budgetState({ spentYuan: cached.spentYuan, dailyYuan, turns: cached.turns }), day, cached: true, error: cached.error };
    }
    const spent = computeGroupSpend({ file, now: at, model: activeModel, table });
    cached = spent;
    cachedAt = at;
    cachedDay = day;
    return {
      ...budgetState({ spentYuan: spent.spentYuan, dailyYuan, turns: spent.turns }),
      day,
      cached: false,
      error: spent.ok ? null : spent.error
    };
  };
}
