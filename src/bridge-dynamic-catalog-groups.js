// 整函数搬出：dynamicCatalogGroups（9 行，原 src/bridge.js L12194~L12202）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDynamicCatalogGroups(deps) {
  const unwrap = deps.unwrap;
  const fetchModelCatalog = deps.fetchModelCatalog;
  const dynamicTierCatalog = deps.dynamicTierCatalog;
  const withTimeout = deps.withTimeout;

  async function dynamicCatalogGroups() {
    if (dynamicTierCatalog.groups && Date.now() - dynamicTierCatalog.at < 120_000) return dynamicTierCatalog.groups;
    const raw = await withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog(dyn)');
    const cat = unwrap(raw, 'session.modelCatalog(dyn)');
    const groups = cat?.catalog?.groups || cat?.groups || [];
    dynamicTierCatalog.at = Date.now();
    dynamicTierCatalog.groups = groups;
    return groups;
  }

  return dynamicCatalogGroups;
}
