// 整函数搬出：sweepSupersededBridgeSessions（33 行，原 src/bridge.js L6344~L6376）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSweepSupersededBridgeSessions(deps) {
  const workspaceRegisteredSessionIds = deps.workspaceRegisteredSessionIds;
  const canArchiveSession = deps.canArchiveSession;
  const log = deps.log;
  const findSupersededBridgeSessions = deps.findSupersededBridgeSessions;
  const findLegacySupersededSessions = deps.findLegacySupersededSessions;
  const canArchiveSupersededPrivate = deps.canArchiveSupersededPrivate;
  const api = deps.api;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const readArchivedSessionIds = deps.readArchivedSessionIds;

  async function sweepSupersededBridgeSessions({ apply = false, minAgeMs, limit } = {}) {
    // 两支合并：登记册里的（新） + 工作区里的遗留（老）。同一条会话只出现一次。
    const merged = new Map();
    const workspaceIds = workspaceRegisteredSessionIds();
    for (const item of findSupersededBridgeSessions({ minAgeMs, limit, workspaceIds })) merged.set(item.sessionId, item);
    for (const item of findLegacySupersededSessions({ limit })) if (!merged.has(item.sessionId)) merged.set(item.sessionId, item);
    const found = [...merged.values()].sort((a, b) => a.createdAt - b.createdAt);
    if (!apply) return { ok: true, dryRun: true, count: found.length, items: found };
    let archived = 0;
    const failed = [];
    for (const item of found) {
      try {
        // 登记册那支：私聊也归档，但走收窄例外（在册 + 无映射 + 安静），群聊照旧放行。
        // 遗留那支：位置已限定在桥接专用工作区，且无映射 + 文件安静，判据等价，直接收。
        if (!item.legacy && !canArchiveSession(item.key) && !canArchiveSupersededPrivate(item.key, item.sessionId, { mtime: item.mtime })) continue;
        await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        archived += 1;
        log(`已归档被换掉的旧会话 ${item.sessionId}（${item.key || (item.legacy ? '工作区遗留' : '未映射')}，最后活动 ${new Date(item.mtime || item.createdAt).toLocaleString('zh-CN', { hour12: false })}）`);
      } catch (error) {
        failed.push({ sessionId: item.sessionId, error: error?.message ?? String(error) });
      }
    }
    // 回读校验：API 报成功不等于台账真的多了一条（不在工作区的会话是 no-op）。
    // 只把「台账确认」的条数报给调用方，避免日志里出现「已归档 30 个」但列表一个没少的假象。
    let verified = 0;
    try {
      const after = readArchivedSessionIds();
      for (const item of found) if (after.has(item.sessionId)) verified += 1;
    } catch { /* 读不到台账就只报 API 成功数，不猜 */ }
    const noop = archived - verified;
    if (noop > 0) log(`归档回读校验：${archived} 条报告成功，其中 ${noop} 条未出现在归档台账（no-op，已不再计入清扫名额）`);
    return { ok: failed.length === 0, dryRun: false, count: found.length, archived, verified, failed };
  }

  return sweepSupersededBridgeSessions;
}
