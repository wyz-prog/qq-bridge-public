// 整函数搬出：readSessionModel（28 行，原 src/bridge.js L12907~L12934）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReadSessionModel(deps) {
  const sessionModelReadCache = deps.sessionModelReadCache;
  const SESSION_MODEL_READ_TTL_MS = deps.SESSION_MODEL_READ_TTL_MS;
  const api = deps.api;
  const withTimeout = deps.withTimeout;

  async function readSessionModel(sessionId) {
    const hit = sessionModelReadCache.get(sessionId);
    if (hit && Date.now() - Number(hit.at) < SESSION_MODEL_READ_TTL_MS) return hit.value;
    let value = null;
    try {
      const r = await withTimeout(api.callUnary('session/projections', { sessionId }), 2500, 'session/projections');
      const v = ((r?.result ?? r)?.value ?? r?.value ?? {});
      // 优先读 next（下一次真正会用的档，selectModel 后立即更新）；
      // lastUsed 要等回合跑完才动，拿它判会把手动改动的检测拖后一整轮、甚至误判。
      const sel = v?.values?.modelSelection?.next
        ?? v?.values?.modelSelection?.lastUsed
        ?? v?.values?.modelSelection
        ?? null;
      if (sel && typeof sel === 'object' && (sel.provider || sel.providerId) && (sel.model || sel.modelId)) {
        value = {
          provider: String(sel.provider ?? sel.providerId ?? ''),
          model: String(sel.model ?? sel.modelId ?? ''),
          effort: String(sel.reasoningEffort ?? ''),
        };
      }
    } catch { value = null; }
    sessionModelReadCache.set(sessionId, { at: Date.now(), value });
    if (sessionModelReadCache.size > 400) {
      const first = sessionModelReadCache.keys().next().value;
      if (first) sessionModelReadCache.delete(first);
    }
    return value;
  }

  return readSessionModel;
}
