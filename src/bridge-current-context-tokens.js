// 整函数搬出：currentContextTokens（37 行，原 src/bridge.js L14414~L14450）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCurrentContextTokens(deps) {
  const keyContextCache = deps.keyContextCache;
  const tokenLedger = deps.tokenLedger;
  const KEY_CONTEXT_CACHE_TTL_MS = deps.KEY_CONTEXT_CACHE_TTL_MS;
  const getState = deps.getState;

  function currentContextTokens(key) {
    if (!key) return 0;
    // 2026-11-29：账本行只按 key 过滤，会把「上一个本子」的体积算到「这一个本子」头上。
    // 实测换本子后新会话还没记账的那几秒，连续多次轮换都读到同一个陈旧 159K，
    // 于是刚建的新本子立刻又「到水位」——连环拆本子、旧会话越堆越多。
    // 上下文体积属于 session，不属于 QQ 会话 key，必须按当前映射的 sessionId 取；
    // 当前没有映射（已退役/尚未建）就返回 0，让调用方按「新会话」处理。
    const currentSessionId = getState().sessions && typeof getState().sessions === 'object'
      ? String(getState().sessions[key] || '') : '';
    if (!currentSessionId) {
      keyContextCache.delete(key);
      return 0;
    }
    try {
      const rows = tokenLedger.recent(500).filter((r) => r && r.key === key && r.sessionId === currentSessionId);
      if (rows.length) {
        let best = rows[0];
        for (const r of rows) {
          if (Number(r.time || 0) > Number(best.time || 0)) best = r;
        }
        const sum = Number(best.cacheMiss || 0) + Number(best.cacheHit || 0) + Number(best.cacheWrite || 0);
        if (Number.isFinite(sum) && sum > 0) {
          keyContextCache.set(key, { sessionId: currentSessionId, tokens: sum, at: Date.now() });
          return sum;
        }
      }
    } catch {
      /* 落到下面的缓存兜底 */
    }
    const cached = keyContextCache.get(key);
    if (cached && cached.sessionId === currentSessionId
      && Number(cached.tokens) > 0 && Date.now() - Number(cached.at || 0) < KEY_CONTEXT_CACHE_TTL_MS) {
      return Number(cached.tokens);
    }
    if (cached) keyContextCache.delete(key);
    return 0;
  }

  return currentContextTokens;
}
