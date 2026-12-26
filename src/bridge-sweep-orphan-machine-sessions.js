// 整函数搬出：sweepOrphanMachineSessions（30 行，原 src/bridge.js L6060~L6089）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSweepOrphanMachineSessions(deps) {
  const log = deps.log;
  const path = deps.path;
  const findOrphanMachineSessions = deps.findOrphanMachineSessions;
  const api = deps.api;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const readArchivedSessionIds = deps.readArchivedSessionIds;

  async function sweepOrphanMachineSessions({ apply = false, minAgeMs, limit } = {}) {
    const found = findOrphanMachineSessions({ minAgeMs, limit });
    if (!apply) return { ok: true, dryRun: true, count: found.length, items: found.map((f) => ({ sessionId: f.sessionId, cwd: f.cwd, title: f.title, createdAt: new Date(f.createdAt).toISOString() })) };
    let archived = 0;
    const failed = [];
    for (const item of found) {
      try {
        await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        archived += 1;
        log(`已归档孤儿机器会话 ${item.sessionId}（${path.basename(path.dirname(item.cwd))}）`);
      } catch (e) {
        failed.push({ sessionId: item.sessionId, error: e?.message ?? String(e) });
        log(`归档孤儿机器会话失败 ${item.sessionId}: ${e?.message ?? e}`);
      }
    }
    // 回读验证：DSH 对**未登记**的 id 会返回成功但什么也不做（no-op），
    // 只看 API 返回就会打出「已归档 40 个」的假成功。这里以台账为准。
    let verified = 0;
    try {
      const after = readArchivedSessionIds();
      for (const item of found) if (after.has(item.sessionId)) verified += 1;
    } catch { /* 读不到台账就只报 archived，不猜 */ }
    const noop = archived - verified;
    if (archived > 0 && verified === 0) {
      log(`⚠️ 归档回读校验失败：${archived} 条 API 均返回成功，但台账一条都没多 —— 这些会话很可能未登记在 workspace，归档是空操作（不作为）`);
    } else if (noop > 0) {
      log(`归档回读校验：${archived} 条报告成功，其中 ${noop} 条未出现在台账（疑似 no-op）`);
    }
    return { ok: failed.length === 0, dryRun: false, count: found.length, archived, verified, failed };
  }

  return sweepOrphanMachineSessions;
}
