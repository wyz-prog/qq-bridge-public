// 链条请求频率闸（2026-12-05）。
//
// 为什么需要：并发闸（tierConcurrency/providerConcurrency）只管「同时在途几路」，
// 不管「一分钟内发了多少」。config 里 providerLimits.*.rpm 长期只是登记口径，
// 注释明写「不拿 rpm 限流、不设人为频率阀」。密集投递、补投风暴、多会话同厂
// 撞车都能把账号打到 429（dumate 实测 10rpm/号撞墙）。这里补上频率维度：
//   · 档级 + 厂级双层滑动窗口，任一满就拦；
//   · 撞 429 自动把该厂/档的有效 RPM 压到 1/4，冷却后恢复；
//   · 只给显式配置的档/厂设限，没配的返回 0 = 不限（不知道限额就不瞎限）。
//
// 纯计算、不碰网络、不写文件，便于单测注入 fake clock 真跑。

export const RPM_WINDOW_MS = 60_000;
export const RATE_PENALTY_MS = 30 * 60_000;

const pick = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/** 档级 RPM 上限（只查 tierRpm；0 = 不限）。 */
export function tierRpmLimit(cfg, tier) {
  const t = cfg?.dsh?.tierRpm;
  return t && typeof t === 'object' ? pick(t[tier]) : 0;
}

/** 厂级 RPM 上限（只查 providerRpm；0 = 不限）。 */
export function providerRpmLimit(cfg, provider) {
  const p = cfg?.dsh?.providerRpm;
  return p && typeof p === 'object' ? pick(p[provider]) : 0;
}

/** 综合有效 RPM（档级 > 厂级 > 默认）——给收紧时取基准，两条轴独立判定仍用上面两个函数。 */
export function rpmLimitFrom(cfg, tier, provider) {
  return tierRpmLimit(cfg, tier) || providerRpmLimit(cfg, provider) || pick(cfg?.dsh?.rpmDefault);
}

/** 窗口内的请求数：只统计 (now - windowMs, now] 的时间戳。 */
export function windowCount(hits, now, windowMs = RPM_WINDOW_MS) {
  const cutoff = now - windowMs;
  let n = 0;
  for (const t of hits || []) if (Number(t) > cutoff) n += 1;
  return n;
}

/** 窗口是否还允许一次请求（limit<=0 = 不限）。 */
export function windowAllows(hits, now, limit, windowMs = RPM_WINDOW_MS) {
  if (!(limit > 0)) return true;
  return windowCount(hits, now, windowMs) < limit;
}

/** 窗口内最早一次请求距今多久 —— 作为「还要等多久」的提示。 */
function waitMs(hits, now, limit, windowMs = RPM_WINDOW_MS) {
  if (!(limit > 0)) return 0;
  const cutoff = now - windowMs;
  let oldest = Infinity;
  for (const t of hits || []) {
    const v = Number(t);
    if (v > cutoff && v < oldest) oldest = v;
  }
  if (!Number.isFinite(oldest)) return 0;
  return Math.max(1000, Math.min(windowMs, oldest + windowMs - now));
}

export function createChainRateLimiter(nowFn = Date.now) {
  const tierHits = new Map(); // tier -> number[]（时间戳）
  const provHits = new Map(); // provider -> number[]
  const tierPenalty = new Map(); // tier -> { limit, until }
  const provPenalty = new Map(); // provider -> { limit, until }

  const now = () => Number(nowFn()) || Date.now();
  const arr = (map, key) => {
    let a = map.get(key);
    if (!a) { a = []; map.set(key, a); }
    return a;
  };
  const prune = (a, t) => {
    const cutoff = t - RPM_WINDOW_MS;
    let i = 0;
    while (i < a.length && Number(a[i]) <= cutoff) i += 1;
    if (i > 0) a.splice(0, i);
  };

  function effectiveLimit(cfg, tier, provider, nowMs) {
    const pt = tierPenalty.get(tier);
    const pp = provPenalty.get(provider);
    const active = (p) => p && Number(p.until) > nowMs;
    return {
      tierLimit: active(pt) ? Math.max(1, Number(pt.limit) || 1) : tierRpmLimit(cfg, tier),
      provLimit: active(pp) ? Math.max(1, Number(pp.limit) || 1) : providerRpmLimit(cfg, provider),
    };
  }

  return {
    /** 这一档/厂此刻还能不能发。不记账，可反复只读调用。 */
    allows({ tier, provider, cfg, now: at }) {
      const t = at == null ? now() : Number(at);
      const ta = arr(tierHits, tier);
      const pa = arr(provHits, provider);
      prune(ta, t);
      prune(pa, t);
      const { tierLimit, provLimit } = effectiveLimit(cfg, tier, provider, t);
      const usedTier = windowCount(ta, t);
      const usedProv = windowCount(pa, t);
      const ok = windowAllows(ta, t, tierLimit) && windowAllows(pa, t, provLimit);
      return {
        ok,
        usedTier,
        usedProv,
        tierLimit,
        provLimit,
        waitMs: ok ? 0 : Math.max(waitMs(ta, t, tierLimit), waitMs(pa, t, provLimit)),
      };
    },

    /** 真发一次请求后记账（档级 + 厂级各记一笔）。 */
    record({ tier, provider, cfg, now: at }) {
      const t = at == null ? now() : Number(at);
      prune(arr(tierHits, tier), t);
      prune(arr(provHits, provider), t);
      arr(tierHits, tier).push(t);
      arr(provHits, provider).push(t);
    },

    /** 撞 429/限流：把有效 RPM 压到 1/4（最少 1），惩罚期内不重复罚。 */
    tighten({ tier, provider, cfg, now: at, ms = RATE_PENALTY_MS, scope = 'provider' }) {
      const t = at == null ? now() : Number(at);
      let changed = false;
      if (scope !== 'tier' && provider) {
        const cur = effectiveLimit(cfg || {}, '', provider, t).provLimit;
        const old = provPenalty.get(provider);
        // cur=0（厂级没配上限）就不凭空发明一条；只对已配置上限的厂收紧。
        if (cur > 1 && !(old && Number(old.until) > t)) {
          provPenalty.set(provider, { limit: Math.max(1, Math.floor(cur / 4)), until: t + ms });
          changed = true;
        }
      }
      if (scope !== 'provider' && tier) {
        const cur = effectiveLimit(cfg || {}, tier, '', t).tierLimit;
        const old = tierPenalty.get(tier);
        if (cur > 1 && !(old && Number(old.until) > t)) {
          tierPenalty.set(tier, { limit: Math.max(1, Math.floor(cur / 4)), until: t + ms });
          changed = true;
        }
      }
      return changed;
    },

    /** 只读快照：给 /api/model-health 与诊断脚本。 */
    snapshot({ cfg, now: at } = {}) {
      const t = at == null ? now() : Number(at);
      const tiers = [...new Set([...tierHits.keys(), ...tierPenalty.keys()])].sort().map((tier) => {
        const a = arr(tierHits, tier);
        prune(a, t);
        const pen = tierPenalty.get(tier);
        const lim = effectiveLimit(cfg || {}, tier, '', t).tierLimit;
        return {
          tier,
          limit: lim,
          inUse: windowCount(a, t),
          waitMs: waitMs(a, t, lim),
          penaltyUntil: pen && Number(pen.until) > t ? Number(pen.until) : 0,
        };
      });
      const providers = [...new Set([...provHits.keys(), ...provPenalty.keys()])].sort().map((provider) => {
        const a = arr(provHits, provider);
        prune(a, t);
        const pen = provPenalty.get(provider);
        const lim = effectiveLimit(cfg || {}, '', provider, t).provLimit;
        return {
          provider,
          limit: lim,
          inUse: windowCount(a, t),
          waitMs: waitMs(a, t, lim),
          penaltyUntil: pen && Number(pen.until) > t ? Number(pen.until) : 0,
        };
      });
      return { ok: true, at: t, windowMs: RPM_WINDOW_MS, defaultLimit: Number(cfg?.dsh?.rpmDefault) || 0, tiers, providers };
    },
  };
}
