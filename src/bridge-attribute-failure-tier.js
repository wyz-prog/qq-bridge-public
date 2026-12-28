// 整函数搬出：attributeFailureTier（12 行，原 src/bridge.js L11549~L11560）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { normalizeProviderId } from './bridge-pure-utils-misc.js';
export function createAttributeFailureTier(deps) {
  const fingerprintProviderOf = deps.fingerprintProviderOf;

  function attributeFailureTier(input) {
    const { msg = '', candidateTier = '', chain = [] } = input || {};
    const fp = fingerprintProviderOf(msg);
    if (!fp) return { tier: candidateTier, corrected: false, provider: '' };
    const candProv = normalizeProviderId(String(candidateTier || '').split('/')[0]);
    if (candProv === fp) return { tier: candidateTier, corrected: false, provider: fp };
    const hit = (Array.isArray(chain) ? chain : []).find((t) => t && normalizeProviderId(String(t.provider)) === fp);
    if (hit) {
      return { tier: `${hit.provider}/${hit.model}`, corrected: true, provider: fp, from: candidateTier };
    }
    return { tier: '', corrected: true, provider: fp, from: candidateTier, reason: 'chain-has-no-such-provider' };
  }

  return attributeFailureTier;
}
