// 整函数搬出：recordServeSuccessFor（12 行，原 src/bridge.js L11449~L11460）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordServeSuccessFor(deps) {
  const sessionModelCache = deps.sessionModelCache;
  const recordTierOutcome = deps.recordTierOutcome;
  const SESSION_MODEL_CACHE_TTL_MS = deps.SESSION_MODEL_CACHE_TTL_MS;
  const state = deps.state;

  function recordServeSuccessFor(key) {
    try {
      const sid = state?.sessions?.[key] ? String(state.sessions[key]) : '';
      if (!sid) return null;
      const known = sessionModelCache.get(sid);
      if (!known || !known.provider || !known.model) return null;
      if (Date.now() - Number(known.at || 0) > SESSION_MODEL_CACHE_TTL_MS) return null;
      return recordTierOutcome(`${known.provider}/${known.model}`, 'ok');
    } catch {
      return null; // 打点失败绝不影响发送
    }
  }

  return recordServeSuccessFor;
}
