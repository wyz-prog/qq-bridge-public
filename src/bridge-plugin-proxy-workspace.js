// 整函数搬出：pluginProxyWorkspace（8 行，原 src/bridge.js L10980~L10987）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPluginProxyWorkspace(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const unwrap = deps.unwrap;
  const getPluginProxyWorkspaceId = deps.getPluginProxyWorkspaceId;
  const setPluginProxyWorkspaceId = deps.setPluginProxyWorkspaceId;
  const api = deps.api;
  const STATE_DIR = deps.STATE_DIR;

  async function pluginProxyWorkspace() {
    if (getPluginProxyWorkspaceId()) return getPluginProxyWorkspaceId();
    const dir = path.join(STATE_DIR, 'plugin-proxy-ws');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 已存在 */ }
    const value = unwrap(await api.workspace.create({ path: dir }), 'workspace.create(plugin-proxy)');
    setPluginProxyWorkspaceId(value.workspace.workspaceId);
    return getPluginProxyWorkspaceId();
  }

  return pluginProxyWorkspace;
}
