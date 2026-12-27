// 整函数搬出：archiveRetiredGroupSessions（24 行，原 src/bridge.js L7219~L7242）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createArchiveRetiredGroupSessions(deps) {
  const canArchiveSession = deps.canArchiveSession;
  const log = deps.log;
  const hideArchivedProjection = deps.hideArchivedProjection;
  const api = deps.api;
  const state = deps.state;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const saveState = deps.saveState;

  async function archiveRetiredGroupSessions(key) {
    if (!canArchiveSession(key)) return;
    const list = state.retiredSessions?.[key];
    if (!Array.isArray(list) || list.length === 0) return;
    const remain = [];
    let archivedCount = 0;
    for (const sessionId of list) {
      // 绝不动当前映射里的会话（竞态下 retiredSessions 可能还没被清理）。
      if (!sessionId || sessionId === state.sessions[key]) { continue; }
      try {
        await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        archivedCount += 1;
        // 归档是空操作：同步隐藏投影，旧会话才真从界面消失（不影响主流程）
        hideArchivedProjection(sessionId, `群聊收旧 ${key}`);
      } catch (error) {
        // 归档失败不丢登记：留到下次新建时重试，而不是静默放弃。
        remain.push(sessionId);
        log(`归档群聊旧会话失败 ${key} / ${sessionId}: ${error?.message ?? error}`);
      }
    }
    state.retiredSessions[key] = remain;
    saveState();
    if (archivedCount > 0) log(`[archive] ${key} 已归档 ${archivedCount} 个历史会话${remain.length ? `，另有 ${remain.length} 个待重试` : ''}`);
  }

  return archiveRetiredGroupSessions;
}
