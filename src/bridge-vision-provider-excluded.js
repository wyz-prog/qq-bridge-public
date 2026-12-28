// 整函数搬出：visionProviderExcluded（11 行，原 src/bridge.js L5249~L5259）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { normalizeProviderId } from './bridge-pure-utils-misc.js';
export function createVisionProviderExcluded(deps) {
  const cfg = deps.cfg;

  function visionProviderExcluded(provider, model, key) {
    const keyPrefix = key ? String(key).split(':')[0] : '';
    const raw = keyPrefix === 'private'
      ? cfg.dsh?.privateExcludeProviders
      : keyPrefix === 'internal'
        ? (Array.isArray(cfg.dsh?.internalExcludeProviders) ? cfg.dsh.internalExcludeProviders : ['zhipu'])
        : null;
    if (!Array.isArray(raw)) return false;
    const norm = normalizeProviderId(String(provider));
    const set = new Set(raw.map((x) => String(x)));
    return set.has(norm) || set.has(`${norm}/${model}`);
  }

  return visionProviderExcluded;
}
