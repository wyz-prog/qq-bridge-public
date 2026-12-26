// 整函数搬出：applySessionTitle（15 行，原 src/bridge.js L12719~L12733）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createApplySessionTitle(deps) {
  const log = deps.log;
  const resolveSessionTitle = deps.resolveSessionTitle;
  const api = deps.api;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const state = deps.state;

  async function applySessionTitle(sessionId, key, { fresh = false } = {}) {
    if (!sessionId || !key) return '';
    const title = await resolveSessionTitle(key, { fresh });
    if (!title) return '';
    try {
      await withTimeout(api.sessions.rename({ sessionId, title }), DSH_CONTROL_TIMEOUT_MS, 'session.rename');
      if (!state.sessionTitleApplied || typeof state.sessionTitleApplied !== 'object') state.sessionTitleApplied = {};
      state.sessionTitleApplied[key] = title;
      log(`会话 ${key} 已命名为「${title}」`);
      return title;
    } catch (error) {
      log(`会话命名失败 ${key} -> 「${title}」：${error?.message ?? error}`);
      return '';
    }
  }

  return applySessionTitle;
}
