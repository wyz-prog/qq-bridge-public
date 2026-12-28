// 整函数搬出：detectManualModelChange（19 行，原 src/bridge.js L12325~L12343）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDetectManualModelChange(deps) {
  const readAppliedBaseline = deps.readAppliedBaseline;
  const sessionModelCache = deps.sessionModelCache;
  const readSessionModel = deps.readSessionModel;
  const manualPinOf = deps.manualPinOf;
  const setManualPin = deps.setManualPin;

  async function detectManualModelChange(sessionId, key) {
    if (!key || !/^(private|group):/.test(String(key))) return;
    const cur = await readSessionModel(sessionId);
    if (!cur || !cur.provider || !cur.model) return;
    // 只认「同一会话」的基线：会话被重建后当前模型是新会话的默认值，
    // 拿旧基线比会把它误判成人工改动（2026-11-27 设计时排掉）。
    const base = readAppliedBaseline(key);
    const last = (base && base.sid === String(sessionId)) ? base : (() => {
      const c = sessionModelCache.get(sessionId);
      return c && c.actualProvider && c.actualModel
        ? { provider: c.actualProvider, model: c.actualModel }
        : null;
    })();
    if (!last) return; // 不知道桥接上次设了啥，不判（否则重启后第一条消息会误伤）
    if (cur.provider === last.provider && cur.model === last.model) return;
    const existing = manualPinOf(key);
    if (existing && existing.provider === cur.provider && existing.model === cur.model) return;
    setManualPin(key, cur.provider, cur.model, cur.effort);
  }

  return detectManualModelChange;
}
