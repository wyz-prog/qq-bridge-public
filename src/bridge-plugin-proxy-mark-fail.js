// 整函数搬出：pluginProxyMarkFail（16 行，原 src/bridge.js L11295~L11310）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPluginProxyMarkFail(deps) {
  const log = deps.log;
  const pluginProxyHealthLoad = deps.pluginProxyHealthLoad;
  const pluginProxyHealthState = deps.pluginProxyHealthState;
  const pluginProxyHealthSave = deps.pluginProxyHealthSave;
  const PLUGIN_PROXY_FAILS_TO_DEMOTE = deps.PLUGIN_PROXY_FAILS_TO_DEMOTE;
  const PLUGIN_PROXY_DEMOTE_MS = deps.PLUGIN_PROXY_DEMOTE_MS;

  function pluginProxyMarkFail(provider, why) {
    const health = pluginProxyHealthLoad();
    const prev = pluginProxyHealthState(provider);
    const fails = prev.fails + 1;
    const demote = fails >= PLUGIN_PROXY_FAILS_TO_DEMOTE;
    health[provider] = {
      fails,
      demotedUntil: demote ? Date.now() + PLUGIN_PROXY_DEMOTE_MS : prev.demotedUntil,
      lastWhy: String(why || '').slice(0, 200),
      updatedAt: new Date().toISOString(),
    };
    pluginProxyHealthSave();
    if (demote) {
      log(`[plugin-proxy] ${provider} 连续失败 ${fails} 次 → 临时降级 ${PLUGIN_PROXY_DEMOTE_MS / 60_000} 分钟（原因：${String(why || '').slice(0, 100)}）`);
    }
  }

  return pluginProxyMarkFail;
}
