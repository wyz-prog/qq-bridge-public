// 整函数搬出：fetchModelCatalog（9 行，原 src/bridge.js L5919~L5927）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFetchModelCatalog(deps) {
  const api = deps.api;

  async function fetchModelCatalog() {
    // 2026-12-19（DSH 0.3 迁移）：旧的 `session.modelCatalog` / `session.models` 两个 RPC 在 0.3 上
    // **都回 404**（实测：transport failure for /api/session/modelCatalog、/api/session/models），
    // 0.3 换成了 `models.catalog`（app.asar 里的迁移说明原文：Replace `remote.session.modelCatalog()`
    // with `remote.models.catalog()`）。新返回体 {default, routableProviders, groups, failures}
    // 里 groups[].models[].id 与旧口径一致，消费方（dynamicCatalogGroups / reconcileDynamicTier）不用改。
    // 旧路由保留在下面当兜底：回退到 0.1.x 的 DSH 时仍然能拿到目录。
    try {
      return await api.callUnary('models.catalog', {});
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
    }
    try {
      return await api.callUnary('session.modelCatalog', {});
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
      return api.callUnary('session.models', {});
    }
  }

  return fetchModelCatalog;
}
