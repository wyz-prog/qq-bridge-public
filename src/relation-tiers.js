// 关系身份阶梯（2026-11-26）—— 「到什么程度解锁什么身份」
//
// ── 现状与问题 ───────────────────────────────────────────────────────────
// 关系网（lib-relations-graph.mjs）里，「身份」只有一条来源：她自己写下的标签/备注词
// （家人/同事/同学/朋友/网友…），刻意保守、不按互动量猜——这没错，但结果是：
// **天天陪她说话的人永远只是「网友」，因为没人给过他「朋友」这个标签。**
// 老大要的是「亲密度到多少可以解锁朋友身份」：身份要能**挣**出来，也要能**验**。
//
// ── 社区口径 ─────────────────────────────────────────────────────────────
//   Mio v0.14 关系演化（blog.ax0x.ai/mio-v014-relationship-evolution-zh）：
//     · 关系不让选，得自己处出来（从「刚认识」开始）
//     · 四步流水线：打分 → 衰减（2 天不聊分数自己掉）→ 阶段解析（到阈值进下一阶段）
//       → **跳级验证**（光看分数不够，还得看聊的质量配不配得上；
//          连着刷「我爱你」不会直接跳到最亲密那级）
//     · 每阶段有阈值与**冷却时间**；阶段变化后把关系动态注入 system prompt
//   waifustack：五轴 + 里程碑 + 行为闸（分数要能改变行为）
//   The Sims 双轴：daily（当下态度，可负）+ lifetime（熟悉沉淀）
//
// ── 我们的口径 ───────────────────────────────────────────────────────────
//   阶梯：陌生 → 网友 → 熟人 → 朋友 → 好友 → 挚友
//   触发：综合关系分（合成态度分 0~100）+ 亲密度 + 五轴，各级有自己的门槛；
//   约束：
//     1. **记仇优先**：记仇分 < hostile 的一律不给身份（真实伤过她的人不会因为多轴高就变朋友）
//     2. **冷却**：每级至少停留 N 天才允许再升（防抖，别今天朋友明天挚友）
//     3. **跳级验证**：一次跨 ≥2 级必须有 LLM 验证记录（质量够不够格），没有就停在当前级
//     4. **只升不降靠分数**：降级只发生在记仇线以下或长期不联系（衰减），不做无缘无故掉级
//   行为权限：每一级给一句「她该怎么对他」的分寸指令，接进提示词（只放宽不收紧）。

import fs from 'node:fs';
import path from 'node:path';

export const TIERS = Object.freeze([
  { key: 'stranger', name: '陌生', min: 0, minDays: 0, need: [], behavior: '还不太熟：正常说话，不主动贴上去。' },
  { key: 'net', name: '网友', min: 1, minDays: 0, need: ['打过几次照面'], behavior: '面熟：可以接梗，但别掏心掏肺。' },
  { key: 'familiar', name: '熟人', min: 40, minDays: 1, need: ['综合分 ≥ 40'], behavior: '熟一点了：说话自然些，偶尔可以开玩笑。' },
  { key: 'friend', name: '朋友', min: 60, minDays: 3, need: ['综合分 ≥ 60', '亲密度 ≥ 30'], behavior: '是朋友了：可以主动接话、可以损两句、可以聊点私事。' },
  // 非管理员的天花板：真心朋友（老大拍板 2026-11-26：其他人最多到这级）
  { key: 'close', name: '真心朋友', min: 75, minDays: 7, need: ['综合分 ≥ 75', '投入轴 ≥ 6'], behavior: '关系很好：说话放松、主动找话题都行，偶尔撒娇。' },
  // 以下两级只有管理员（老大）能进
  { key: 'intimate', name: '亲密区', min: 82, minDays: 10, need: ['综合分 ≥ 82', '信任轴 ≥ 7'], adminOnly: true, behavior: '亲密区：可以讲私事、可以主动约、可以撒娇黏人。' },
  { key: 'confidant', name: '私密区', min: 90, minDays: 14, need: ['综合分 ≥ 90', '信任轴 ≥ 8'], adminOnly: true, behavior: '私密区：什么都可以说，连不便说的也愿意讲。' }
]);

/** 非管理员可达到的最高一级（老大拍板 2026-11-26）。 */
export const MAX_TIER_FOR_NORMAL = 'close';

export const TIER_DEFAULTS = Object.freeze({
  hostilityLine: 20,     // 记仇分低于此一律不给身份（与 affinity hostile 同一口径）
  intimacyMin: 30,       // 「朋友」要的亲密度
  devotionMin: 6,        // 「好友」要的投入轴
  trustMin: 8,           // 「挚友」要的信任轴
  verifyJumpLevels: 2    // 跨 ≥2 级要验证（Mio 的「跳级验证」）
});

export function resolveTierConfig(cfg = {}) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.relationTiers) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : true,
    hostilityLine: num(raw.hostilityLine, TIER_DEFAULTS.hostilityLine, 0, 100),
    intimacyMin: num(raw.intimacyMin, TIER_DEFAULTS.intimacyMin, 0, 100),
    devotionMin: num(raw.devotionMin, TIER_DEFAULTS.devotionMin, 1, 10),
    trustMin: num(raw.trustMin, TIER_DEFAULTS.trustMin, 1, 10),
    verifyJumpLevels: num(raw.verifyJumpLevels, TIER_DEFAULTS.verifyJumpLevels, 1, 4)
  };
}

export const tierIndex = (key) => Math.max(0, TIERS.findIndex((t) => t.key === key));

/** 「熟人」及以上的第一级：从这里开始要质量验证（2026-11-28）。 */
const VERIFY_FROM_IDX = tierIndex('familiar');

/**
 * 纯函数：算出「这个人现在该是什么身份」。
 * @param {object} input
 *   score        合成态度分 0~100（统筹层给的）
 *   intimacy    亲密度分 0~100（可选，缺省不给「朋友」）
 *   axes         {trust, affection, respect, excitement, devotion} 1~10（可选）
 *   grudgeScore  记仇分（可选，< hostile 一律不给身份）
 *   current      {tier, since} 当前阶梯与达成时间
 *   verified     是否已有 LLM 跳级验证通过
 *   now          时间戳
 * @returns {{key,name,behavior,blocked,need,progress,next}}
 */
export function evaluateTier(input = {}, config = {}) {
  const cfg = { ...TIER_DEFAULTS, ...resolveTierConfig(config) };
  const now = Number(input.now) || Date.now();
  // 注意：Number(null) === 0，会把「没有数据」当成 0 分——必须显式挡掉空值。
  const numOf = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);
  const score = numOf(input.score);
  const intimacy = numOf(input.intimacy);
  const axes = input.axes || {};
  const grudge = numOf(input.grudgeScore);

  const base = { blocked: '', need: [], progress: 0, next: null, key: 'stranger', name: '陌生', behavior: TIERS[0].behavior };

  // ① 记仇优先：真伤过她的人不给身份（多轴高也洗不白）
  if (grudge !== null && grudge < cfg.hostilityLine) {
    return { ...base, key: 'stranger', name: '陌生', blocked: 'grudge', reason: `记仇分 ${grudge.toFixed(1)} < ${cfg.hostilityLine}：不给身份` };
  }
  if (score === null) return { ...base, blocked: 'no-data', reason: '还没有关系数据' };

  // ② 按门槛逐级往上找（每级都要满足自己的 need）
  const curKey = input.current?.tier || 'stranger';
  const curIdx = tierIndex(curKey);
  const since = Number(input.current?.since) || now;
  const daysInTier = (now - since) / 86400_000;

  let target = TIERS[0];
  let cappedByAdmin = false;
  for (const t of TIERS) {
    if (score < t.min) break;
    const need = [];
    if (t.min >= 60 && (intimacy === null || intimacy < cfg.intimacyMin)) need.push(`亲密度 ≥ ${cfg.intimacyMin}`);
    if (t.key === 'close' && Number(axes.devotion || 0) < cfg.devotionMin) need.push(`投入轴 ≥ ${cfg.devotionMin}`);
    if (t.key === 'intimate' && Number(axes.trust || 0) < 7) need.push('信任轴 ≥ 7');
    if (t.key === 'confidant' && Number(axes.trust || 0) < cfg.trustMin) need.push(`信任轴 ≥ ${cfg.trustMin}`);
    if (need.length) break;
    // 管理员专属区：非管理员到「真心朋友」就是天花板（老大拍板 2026-11-26）
    if (t.adminOnly && !input.isAdmin) {
      const cap = TIERS[Math.max(0, tierIndex(t.key) - 1)] || TIERS[0];
      if (tierIndex(cap.key) > tierIndex(target.key)) target = cap;
      cappedByAdmin = true;   // 触到管理员专属区就标记封顶（哪怕封顶级正好是当前级）
      break;
    }
    target = t;
  }

  const targetIdx = tierIndex(target.key);
  if (targetIdx <= curIdx) {
    // 封顶时也要把「为什么停在���级」说清楚（管理员专属区不是谁都能进）
    return {
      ...base, key: TIERS[curIdx].key, name: TIERS[curIdx].name, behavior: TIERS[curIdx].behavior, current: curKey,
      blocked: cappedByAdmin ? 'admin-only' : '',
      reason: cappedByAdmin ? '非管理员最高只能到「真心朋友」，亲密区/私密区只对管理员开放' : '',
      progress: progressOf(score, target)
    };
  }

  // ③ 冷却：每级至少待够天数才允许再升
  const needDays = TIERS[curIdx + 1]?.minDays ?? 0;
  if (daysInTier < needDays) {
    return {
      ...base, key: TIERS[curIdx].key, name: TIERS[curIdx].name, behavior: TIERS[curIdx].behavior, current: curKey,
      blocked: 'cooldown', reason: `当前级别冷却中（还需 ${Math.ceil(needDays - daysInTier)} 天）`, progress: progressOf(score, target)
    };
  }

  // ④ 跳级验证：一次跨 ≥2 级要 LLM 验证通过（Mio 的「连着刷我爱你不会直接跳」）
  //    2026-11-28 修：验证卡住时不能回落到「陌生」——先落到「验证前能到的最高一级」
  //    （通常就是网友）。以前直接返回当前级，于是没通过验证的人永远显示「陌生」，
  //    明明已经面熟却一个「网友」都没有。熟人及以上仍要等验证通过才放行。
  const needVerify = ((targetIdx - curIdx >= cfg.verifyJumpLevels)
    || (targetIdx >= VERIFY_FROM_IDX && curIdx < VERIFY_FROM_IDX)) && !input.verified;
  if (needVerify) {
    const fallbackIdx = Math.max(curIdx, Math.min(targetIdx - 1, VERIFY_FROM_IDX - 1));
    const fallback = TIERS[fallbackIdx];
    return {
      ...base, key: fallback.key, name: fallback.name, behavior: fallback.behavior, current: curKey,
      blocked: 'needs-verification', pending: target.key,
      reason: fallbackIdx > curIdx
        ? `先到「${fallback.name}」；要到「${target.name}」还得质量验证通过`
        : `想从${TIERS[curIdx].name}到${target.name}：需要质量验证通过`,
      progress: progressOf(score, target)
    };
  }

  return {
    key: target.key, name: target.name, behavior: target.behavior, current: curKey,
    blocked: cappedByAdmin ? 'admin-only' : '', progress: progressOf(score, target), need: [],
    reason: cappedByAdmin ? '非管理员最高只能到「真心朋友」，亲密区/私密区只对管理员开放' : ''
  };
}

/** 进度：当前分距离下一级还差多少（0~1）。 */
function progressOf(score, target) {
  const idx = tierIndex(target.key);
  if (idx <= 0) return 1;
  const cur = TIERS[idx - 1];
  const span = Math.max(1, target.min - cur.min);
  return Math.max(0, Math.min(1, (score - cur.min) / span));
}

/** 给模型看的一行身份指令（只在该级真的解锁时给）。 */
export function tierInstruction(tierKey) {
  const t = TIERS.find((x) => x.key === tierKey);
  if (!t || tierKey === 'stranger') return '';
  return `【关系身份·${t.name}】对${t.name}：${t.behavior}`;
}

/**
 * 阶梯存储：记录每个人当前阶梯与达成时间（冷却要用）。
 */
export function createTierStore(filePath, { log = () => {}, config = {} } = {}) {
  const cfg = resolveTierConfig(config);
  let cache = null;
  let loaded = false;

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.people) { cache = parsed; return cache; }
      }
    } catch (error) {
      log(`[阶梯] 阶梯账本读取失败，按新账本处理：${error?.message ?? error}`);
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
      log(`[阶梯] 阶梯账本写入失败：${error?.message ?? error}`);
    }
  }

  function idOf(key, sender) {
    return `${String(key || '?')}::${String(sender || '未知')}`;
  }

  return {
    get config() { return { ...cfg }; },
    /** 评估某人当前阶梯；达标且无阻塞时落定新阶梯。 */
    evaluate(key, sender, input = {}, now = Date.now()) {
      const store = load();
      const id = idOf(key, sender);
      const rec = store.people[id] || { tier: 'stranger', since: now, verified: false, history: [] };
      const res = evaluateTier({ ...input, current: rec, verified: rec.verified, now }, { socialV2: { relationTiers: cfg } });
      // 验证卡住时也会先落到「网友」这类可无验证到达的级别（blocked=needs-verification），
      // 这属于真实升级，要落账；否则页面永远看不到进步。
      if (res.key !== rec.tier && (!res.blocked || res.blocked === 'needs-verification')) {
        rec.history = rec.history || [];
        rec.history.push({ at: now, from: rec.tier, to: res.key });
        rec.tier = res.key;
        rec.since = now;
        rec.verified = false;
        store.people[id] = rec;
        save();
      } else if (!store.people[id]) {
        store.people[id] = rec;
        save();
      }
      return { ...res, since: rec.since };
    },
    /** 记一次 LLM 跳级验证结果。 */
    markVerified(key, sender, approved, now = Date.now()) {
      const store = load();
      const id = idOf(key, sender);
      const rec = store.people[id] || { tier: 'stranger', since: now, verified: false, history: [] };
      rec.verified = !!approved;
      rec.verifyAt = now;
      store.people[id] = rec;
      save();
      return rec.verified;
    },
    snapshot() {
      const store = load();
      return Object.entries(store.people || {}).map(([id, rec]) => {
        const sep = id.indexOf('::');
        return {
          id,
          key: sep < 0 ? '' : id.slice(0, sep),
          sender: sep < 0 ? id : id.slice(sep + 2),
          tier: rec.tier || 'stranger',
          tierName: (TIERS.find((t) => t.key === (rec.tier || 'stranger')) || TIERS[0]).name,
          since: rec.since || 0,
          verified: !!rec.verified,
          history: rec.history || []
        };
      });
    }
  };
}
