/**
 * lib-session-list-prune.mjs —— 归档后从 sessionIds 移除的纯逻辑（共用模块）
 *
 * 真根（2026-12-08 受控实验）：DSH 的 archiveSession 只写 global.archivedSessionIds，
 * 从不改 tables.workspaces[*].sessionIds。界面按 sessionIds 渲染 → 归档越多次列表越堆
 * （实测 354 个已归档仍在册）。本模块提供判据与纯变换，供根修脚本与桥接常驻清扫共用。
 *
 * 安全：只移除「已归档 ∩ 在册」；家会话/活跃映射/未归档一律保留；归档台账原样不动（可逆）。
 */

/** 纯函数：给出 sessionIds 里应移除的 id（已归档、未在保护集、保持原顺序） */
export function pickRemovable({ sessionIds, archived, protectedIds }) {
  if (!Array.isArray(sessionIds)) return [];
  if (!(archived instanceof Set)) return [];
  const prot = protectedIds instanceof Set ? protectedIds : new Set();
  return sessionIds.filter((sid) => archived.has(sid) && !prot.has(sid));
}

/**
 * 纯变换：对 workspace.json 的内存对象做 prune，返回 { ws, removed }。
 * 不修改入参（深拷贝），保留 global.archivedSessionIds 原样。
 * @param {object} ws  workspace.json 解析后的对象
 * @param {Set} protectedIds 保护集（家会话 + 活跃映射）
 * @param {Set} [archivedOverride] 可选：覆盖归档集合（测试/反向注入用）；默认读 ws.global.archivedSessionIds
 */
export function pruneWorkspaceInMemory(ws, protectedIds, archivedOverride) {
  const archived = archivedOverride instanceof Set
    ? archivedOverride
    : new Set(ws?.global?.archivedSessionIds || []);
  const out = structuredClone(ws);
  const prot = protectedIds instanceof Set ? protectedIds : new Set();
  let removed = 0;
  const workspaces = out?.tables?.workspaces;
  if (!workspaces) return { ws: out, removed: 0 };
  const list = Array.isArray(workspaces) ? workspaces : Object.values(workspaces);
  for (const w of list) {
    if (!w || !Array.isArray(w.sessionIds)) continue;
    const rm = pickRemovable({ sessionIds: w.sessionIds, archived, protectedIds: prot });
    if (!rm.length) continue;
    const rmSet = new Set(rm);
    w.sessionIds = w.sessionIds.filter((s) => !rmSet.has(s));
    removed += rm.length;
  }
  return { ws: out, removed };
}
