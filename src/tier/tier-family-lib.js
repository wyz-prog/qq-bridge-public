// 上游 family 换档（2026-12-05）——同一上游的不同 provider 马甲要当一个厂商处理。
//
// 现场：搭子网关 user_rate_limit_exceeded，privateChain 里 officeace / wps-lingxi /
// dumate 三个马甲被当不同厂商逐档试，光标一路推到链尾，modelscope / router 这些
// 真正不同上游的档反而永远轮不到。修法：认出家族 → 整族一起冷却 → 直接跳族外。
import { normalizeProviderId } from '../bridge-pure-utils-misc.js';

export const DAZI_FAMILY = Object.freeze({
  name: 'dazi',
  members: Object.freeze(['officeace', 'wps-lingxi', 'dumate'])
});

// 2026-12-08 老大指正：小浣熊那几个模型共用同一个厂商账号，应按「一档」算。
// 以前把 sn-sensenova / sn-glm-5-3 / sn-deepseek 当三家上游逐个试，
// 同账号一起限流/回空正文时只是白耗时间，还会把光标推到链尾。
export const RACCOON_FAMILY = Object.freeze({
  name: 'raccoon',
  members: Object.freeze(['raccoon'])
});

/** provider 属于哪个上游 family；不属于任何已登记 family 返回 null。 */
export function familyOfProvider(provider) {
  const p = normalizeProviderId(String(provider ?? '').trim().toLowerCase());
  if (DAZI_FAMILY.members.includes(p)) return DAZI_FAMILY.name;
  if (RACCOON_FAMILY.members.includes(p)) return RACCOON_FAMILY.name;
  return null;
}

/** 账号/上游级限流（不是单模型过载）：搭子网关 429、账号全冷却这类。 */
export function isUpstreamRateLimit(msg) {
  const s = String(msg ?? '');
  return /搭子网关限流|user_rate_limit_exceeded|账号全部在冷却|账号级限流|account.{0,12}rate.?limit/i.test(s);
}

/**
 * 从 current 往后找第一个不属于 family 的档；后面没有就回绕到前面找。
 * 返回链上索引，找不到返回 -1。
 */
export function nextTierOutsideFamily(chain, current, family) {
  const list = Array.isArray(chain) ? chain : [];
  if (!family || !list.length) return -1;
  const inFamily = (t) => familyOfProvider(t?.provider) === family;
  const from = Math.min(Math.max(0, Number(current) || 0), list.length - 1);
  for (let i = from + 1; i < list.length; i++) if (!inFamily(list[i])) return i;
  for (let i = 0; i < from; i++) if (!inFamily(list[i])) return i;
  return -1;
}

/** 整族档位名列表（给 cooldownFamilyTargets 用），族外一档不碰。 */
export function cooldownFamilyTargets(chain, family) {
  const list = Array.isArray(chain) ? chain : [];
  if (!family) return [];
  const out = [];
  for (const t of list) {
    if (familyOfProvider(t?.provider) !== family) continue;
    const name = `${t.provider}/${t.model}`;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}
