// 整函数搬出：findLegacySupersededSessions（29 行，原 src/bridge.js L6054~L6082）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFindLegacySupersededSessions(deps) {
  const path = deps.path;
  const os = deps.os;
  const fs = deps.fs;
  const sessionFileMtime = deps.sessionFileMtime;
  const sessionRetentionCfg = deps.sessionRetentionCfg;
  const cfg = deps.cfg;
  const state = deps.state;
  const readArchivedSessionIds = deps.readArchivedSessionIds;
  const STATE_DIR = deps.STATE_DIR;

  function findLegacySupersededSessions({ limit } = {}) {
    const retention = sessionRetentionCfg();
    const cap = Number.isFinite(Number(limit)) ? Number(limit) : retention.sweepLimit;
    const active = new Set(Object.values(state.sessions || {}));
    const archived = readArchivedSessionIds();
    const reg = state.bridgeSessions && typeof state.bridgeSessions === 'object' ? state.bridgeSessions : {};
    const out = [];
    const wsFile = path.join(os.homedir(), '.dsh', 'storages', 'workspace.json');
    let raw;
    try { raw = JSON.parse(fs.readFileSync(wsFile, 'utf8')); } catch { return out; }
    const workspaces = raw?.tables?.workspaces && typeof raw.tables.workspaces === 'object' ? raw.tables.workspaces : {};
    const targetCwd = path.resolve(cfg.sessionCwd ? String(cfg.sessionCwd) : path.join(STATE_DIR, 'agents'));
    const now = Date.now();
    for (const ws of Object.values(workspaces)) {
      if (!ws || !Array.isArray(ws.sessionIds)) continue;
      let wsPath = '';
      try { wsPath = path.resolve(String(ws.path || '')); } catch { wsPath = ''; }
      if (wsPath !== targetCwd) continue;
      for (const sessionId of ws.sessionIds) {
        if (!sessionId || active.has(sessionId) || archived.has(sessionId)) continue;
        if (reg[sessionId]) continue; // 登记册那一支已经覆盖，别重复
        const mtime = sessionFileMtime(sessionId);
        if (!mtime || now - mtime < retention.quietMs) continue;
        out.push({ sessionId, key: '', createdAt: mtime, mtime, legacy: true });
        if (out.length >= cap) return out;
      }
    }
    return out;
  }

  return findLegacySupersededSessions;
}
