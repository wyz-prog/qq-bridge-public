// 整函数搬出：findOrphanMachineSessions（33 行，原 src/bridge.js L6214~L6246）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFindOrphanMachineSessions(deps) {
  const readRegisteredSessionIds = deps.readRegisteredSessionIds;
  const listDshSessionDirs = deps.listDshSessionDirs;
  const fs = deps.fs;
  const path = deps.path;
  const MACHINE_SESSION_CWD_MARKERS = deps.MACHINE_SESSION_CWD_MARKERS;
  const MACHINE_SESSION_TITLE_RE = deps.MACHINE_SESSION_TITLE_RE;
  const readArchivedSessionIds = deps.readArchivedSessionIds;
  const state = deps.state;

  function findOrphanMachineSessions({ minAgeMs = 6 * 3600 * 1000, limit = 200 } = {}) {
    const archived = readArchivedSessionIds();
    const registered = readRegisteredSessionIds();
    const active = new Set(Object.values(state.sessions || {}));
    const now = Date.now();
    const out = [];
    for (const dir of listDshSessionDirs()) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const rawId = name.slice(0, -5);
        const sessionId = rawId.startsWith('session-') ? rawId : `session-${rawId}`;
        if (archived.has(sessionId) || active.has(sessionId)) continue;
        // 关键闸门：DSH 没登记的会话不在聊天列表，归档它是空操作 —— 直接不看。
        if (!registered.has(sessionId)) continue;
        let rec;
        try { rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))?.record; } catch { continue; }
        if (!rec) continue;
        const cwd = String(rec?.identity?.cwd ?? '');
        const title = String(rec?.rows?.title?.val ?? '');
        const isMachine = MACHINE_SESSION_CWD_MARKERS.some((m) => cwd === m || cwd.startsWith(m + path.sep))
          || MACHINE_SESSION_TITLE_RE.test(title);
        if (!isMachine) continue;
        const createdAt = Number(rec?.identity?.createdAt ?? 0) || 0;
        // 太新的可能是刚重建出来、马上要接着用的（比如黑话学习正在轮换），给它留足缓冲。
        if (!createdAt || now - createdAt < minAgeMs) continue;
        out.push({ sessionId, cwd, title: title.slice(0, 60), createdAt, file: path.join(dir, name) });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  return findOrphanMachineSessions;
}
