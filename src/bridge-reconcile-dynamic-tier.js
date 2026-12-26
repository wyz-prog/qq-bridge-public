// 整函数搬出：reconcileDynamicTier（39 行，原 src/bridge.js L15277~L15315）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReconcileDynamicTier(deps) {
  const logThrottled = deps.logThrottled;
  const dynamicCatalogGroups = deps.dynamicCatalogGroups;
  const raccoonOfficialModels = deps.raccoonOfficialModels;
  const DYNAMIC_CATALOG_PROVIDERS = deps.DYNAMIC_CATALOG_PROVIDERS;
  const withTimeout = deps.withTimeout;

  async function reconcileDynamicTier(picked, key) {
    if (!picked || picked.inherit) return picked;
    const provider = String(picked.provider || '');
    if (!DYNAMIC_CATALOG_PROVIDERS.has(provider)) return picked;

    // ① 唯一真正决定「能不能调」的是 DSH 目录 —— 它才是执行通道。
    //    2026-12-15 实测（这一步纠了上一版的错）：官方 9 个 visible 全 200，但走 DSH 的
    //    probe-model-live 只认 `sn-sensenova-6-9-flash`，`sn-glm-5-3` / `sn-deepseek-v4-1-flash-1214`
    //    一律 `session/model-unavailable`。所以**官方清单不能当可达性判据**，只能当语义参照；
    //    否则会把「官方有、DSH 调不动」的名字留在链上，等于凭空造失败。
    let dshIds = [];
    try {
      const groups = await dynamicCatalogGroups();
      const group = groups.find((g) => g && String(g.id) === provider);
      dshIds = (group?.models || []).map((m) => String(m?.id || '')).filter(Boolean);
    } catch (error) {
      logThrottled(`dyn-tier-dsh:${provider}`, 30 * 60_000,
        `[modelChain] DSH 目录取不到，本轮不对账（按原样走）：${error?.message ?? error}`);
      return picked;
    }
    if (!dshIds.length) return picked; // DSH 目录为空：不动，交给 selectModel 自己报错
    if (dshIds.includes(String(picked.model))) return picked; // DSH 认：直接用（零行为变化）

    // ② DSH 不认 → 换档。换谁：优先「官方也 visible」的（避开 DSH 缓存里已下线的旧名），
    //    再按官方 tags 带 fast（轻量/免费）优先。官方拿不到就退化成纯 DSH 排序。
    let official = null;
    try {
      official = await withTimeout(raccoonOfficialModels(), 4500, 'raccoon/model_catalog');
    } catch { /* 官方拿不到不影响换档，下面会用 DSH 全量 */ }
    const officialSet = new Set((official || []).map((m) => m.name));
    const pool = officialSet.size ? dshIds.filter((n) => officialSet.has(n)) : dshIds.slice();
    const usable = pool.length ? pool : dshIds.slice();
    const fast = (official || []).filter((m) => usable.includes(m.name) && m.tags.includes('fast'));
    const preferred = fast[0]?.name || usable[0];
    logThrottled(`dyn-tier:${provider}:${picked.model}`, 10 * 60_000,
      `[modelChain] ${provider}/${picked.model} 不在 DSH 当前目录（DSH 在册：${dshIds.join(', ')}` +
      `${officialSet.size ? `；官方在册：${[...officialSet].join(', ')}` : ''}）→ 本轮改用 ${provider}/${preferred}`);
    return { ...picked, model: preferred };
  }

  return reconcileDynamicTier;
}
