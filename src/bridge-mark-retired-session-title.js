// 整函数搬出：markRetiredSessionTitle（13 行，原 src/bridge.js L7036~L7048）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMarkRetiredSessionTitle(deps) {
  const log = deps.log;
  const api = deps.api;
  const state = deps.state;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;

  async function markRetiredSessionTitle(sessionId, key) {
    const applied = state.sessionTitleApplied && state.sessionTitleApplied[key];
    if (!applied || typeof applied !== 'string') return;
    const suffix = '（旧）';
    if (applied.endsWith(suffix)) return;
    const title = applied + suffix;
    try {
      await withTimeout(api.sessions.rename({ sessionId, title }), DSH_CONTROL_TIMEOUT_MS, 'session.rename');
      log(`旧会话 ${key} / ${sessionId} 已标记为「${title}」`);
    } catch (error) {
      log(`旧会话改名失败 ${key} / ${sessionId}：${error?.message ?? error}`);
    }
  }

  return markRetiredSessionTitle;
}
