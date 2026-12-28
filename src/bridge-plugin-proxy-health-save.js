// 整函数搬出：pluginProxyHealthSave（8 行，原 src/bridge.js L10951~L10958）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPluginProxyHealthSave(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const PLUGIN_PROXY_HEALTH_FILE = deps.PLUGIN_PROXY_HEALTH_FILE;
  const pluginProxyHealth = deps.pluginProxyHealth;
  const STATE_DIR = deps.STATE_DIR;

  function pluginProxyHealthSave() {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(PLUGIN_PROXY_HEALTH_FILE, JSON.stringify(pluginProxyHealth, null, 2));
    } catch (error) {
      log(`[plugin-proxy] 健康标记落盘失败：${String(error?.message || error).slice(0, 120)}`);
    }
  }

  return pluginProxyHealthSave;
}
