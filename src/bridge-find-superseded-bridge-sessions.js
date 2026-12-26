// 整函数搬出：findSupersededBridgeSessions（27 行，原 src/bridge.js L5962~L5988）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFindSupersededBridgeSessions(deps) {
  const sessionFileMtime = deps.sessionFileMtime;
  const canArchiveSession = deps.canArchiveSession;
  const sessionRetentionCfg = deps.sessionRetentionCfg;
  const canArchiveSupersededPrivate = deps.canArchiveSupersededPrivate;
  const state = deps.state;
  const readArchivedSessionIds = deps.readArchivedSessionIds;

  function findSupersededBridgeSessions({ minAgeMs, limit, workspaceIds } = {}) {
    const retention = sessionRetentionCfg();
    const ageFloor = Number.isFinite(Number(minAgeMs)) ? Number(minAgeMs) : retention.sweepMinAgeMs;
    const cap = Number.isFinite(Number(limit)) ? Number(limit) : retention.sweepLimit;
    const reg = state.bridgeSessions && typeof state.bridgeSessions === 'object' ? state.bridgeSessions : {};
    const active = new Set(Object.values(state.sessions || {}));
    const archived = readArchivedSessionIds();
    const now = Date.now();
    const out = [];
    for (const [sessionId, meta] of Object.entries(reg)) {
      if (!sessionId || active.has(sessionId) || archived.has(sessionId)) continue;
      // 不在工作区里 = 归档注定是 no-op，直接跳过（不再报假成功、不再占名额）
      if (workspaceIds && !workspaceIds.has(sessionId)) continue;
      const at = Number(meta?.at || 0);
      if (!at || now - at < ageFloor) continue;
      const mtime = sessionFileMtime(sessionId);
      if (mtime && now - mtime < retention.quietMs) continue; // 还在跑/刚建
      const item = { sessionId, key: String(meta?.key || ''), createdAt: at, mtime };
      // 归档守卫前移：不合格的项不能占 sweepLimit 名额，
      // 否则 30 个「还不能收」的项就能把真正能收的旧会话永远挤到下一轮之后。
      if (!canArchiveSession(item.key) && !canArchiveSupersededPrivate(item.key, item.sessionId, { mtime })) continue;
      out.push(item);
      if (out.length >= cap) break;
    }
    out.sort((a, b) => a.createdAt - b.createdAt); // 老的先收
    return out;
  }

  return findSupersededBridgeSessions;
}
