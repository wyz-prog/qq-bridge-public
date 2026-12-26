// 整函数搬出：pluginProxyMarkOk（8 行，原 src/bridge.js L10964~L10971）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPluginProxyMarkOk(deps) {
  const log = deps.log;
  const pluginProxyHealthLoad = deps.pluginProxyHealthLoad;
  const pluginProxyHealthState = deps.pluginProxyHealthState;
  const pluginProxyHealthSave = deps.pluginProxyHealthSave;

  function pluginProxyMarkOk(provider) {
    const health = pluginProxyHealthLoad();
    const prev = pluginProxyHealthState(provider);
    if (!prev.fails && !prev.demotedUntil) return;
    health[provider] = { fails: 0, demotedUntil: 0, updatedAt: new Date().toISOString() };
    pluginProxyHealthSave();
    log(`[plugin-proxy] ${provider} 已恢复（连续失败计数清零，解除临时降级）`);
  }

  return pluginProxyMarkOk;
}
