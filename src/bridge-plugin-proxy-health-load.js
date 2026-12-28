// 整函数搬出：pluginProxyHealthLoad（8 行，原 src/bridge.js L10943~L10950）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPluginProxyHealthLoad(deps) {
  const fs = deps.fs;
  const getPluginProxyHealth = deps.getPluginProxyHealth;
  const setPluginProxyHealth = deps.setPluginProxyHealth;
  const PLUGIN_PROXY_HEALTH_FILE = deps.PLUGIN_PROXY_HEALTH_FILE;

  function pluginProxyHealthLoad() {
    if (getPluginProxyHealth()) return getPluginProxyHealth();
    try {
      const parsed = JSON.parse(fs.readFileSync(PLUGIN_PROXY_HEALTH_FILE, 'utf8'));
      setPluginProxyHealth(parsed && typeof parsed === 'object' ? parsed : {});
    } catch { setPluginProxyHealth({}); }
    return getPluginProxyHealth();
  }

  return pluginProxyHealthLoad;
}
