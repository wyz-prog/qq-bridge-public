// 整函数搬出：catalogTierCanSeeImages（16 行，原 src/bridge.js L5126~L5141）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCatalogTierCanSeeImages(deps) {
  const tierHealth = deps.tierHealth;
  const isTierBlocked = deps.isTierBlocked;
  const recentBadCount = deps.recentBadCount;
  const tierProbe = deps.tierProbe;
  const visionProviderExcluded = deps.visionProviderExcluded;
  const visionTierPaidAllowed = deps.visionTierPaidAllowed;
  const catalogDeclaresImage = deps.catalogDeclaresImage;
  const visionTierFitsContext = deps.visionTierFitsContext;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;
  const VISION_TWIN_MISSING = deps.VISION_TWIN_MISSING;

  function catalogTierCanSeeImages(picked, key) {
    if (!IMAGE_DESCRIBE.trustCatalogImages) return false;
    if (!picked || !picked.provider || !picked.model) return false;
    const tier = `${picked.provider}/${picked.model}`;
    if (VISION_BLIND_TIERS.has(tier)) return false;
    if (VISION_TWIN_MISSING.has(tier)) return false;
    if (isTierBlocked(tier)) return false;
    if (recentBadCount(tierHealth.get(tier)) >= 2) return false;
    const probe = tierProbe(tier);
    if (probe && (probe.kind === 'quota' || probe.kind === 'hard')) return false;
    if (visionProviderExcluded(picked.provider, picked.model, key)) return false;
    if (!visionTierPaidAllowed(picked.provider, picked.model, key)) return false;
    if (!catalogDeclaresImage(picked.model)) return false;
    if (!visionTierFitsContext(picked.provider, picked.model, key)) return false;
    return true;
  }

  return catalogTierCanSeeImages;
}
