// 整函数搬出：tierLoadSnapshot（17 行，原 src/bridge.js L12340~L12356）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTierLoadSnapshot(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const resolveModelChain = deps.resolveModelChain;
  const turnLastEventAt = deps.turnLastEventAt;
  const TIER_CONCURRENCY_ACTIVE_MS = deps.TIER_CONCURRENCY_ACTIVE_MS;
  const state = deps.state;

  function tierLoadSnapshot() {
    const now = Date.now();
    const load = new Map();
    const inv = new Map(); // sessionId -> key
    for (const [k, sid] of Object.entries(state.sessions || {})) inv.set(String(sid), k);
    for (const [sid, at] of turnLastEventAt) {
      if (now - Number(at) > TIER_CONCURRENCY_ACTIVE_MS) continue;
      const key = inv.get(String(sid));
      if (!key) continue;
      const chain = resolveModelChain(key);
      const t = chain[Number(modelChainCursor.get(key) ?? 0)];
      if (!t) continue;
      const tier = `${t.provider}/${t.model}`;
      load.set(tier, (load.get(tier) || 0) + 1);
    }
    return load;
  }

  return tierLoadSnapshot;
}
