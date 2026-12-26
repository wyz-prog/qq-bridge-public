/**
 * 多来源交叉验证（2026-12-13，成熟度「安全与来源」第三段）。
 *
 * 这维一直扣在"外部来源核不了真伪"——那是客观上限，任何系统单看一条材料都判不了真假。
 * 但有一件事是能算的、而且不靠模型：**同一件事有几个相互独立的来源在说**。
 * 两个不同网站、一个网页 + 一次真实对话，互不抄，却指向同一条结论，这条的可信度
 * 就该比"只有一个出处"高；反过来，一个从没被第二方印证过的条目却标着高信任，是风险点。
 *
 * 边界（只做这三件，不多做）：
 *   1. identityOf(source)：来源身份。URL 取 host，其它取 kind；unknown / 空 不算独立证据。
 *   2. corroborationOf(item, pool)：这条有几个独立来源在说同一件事 + 建议抬升多少。
 *   3. singleSourceHighTrust(items)：单来源却高信任的风险清单（只报告，不改）。
 *
 * 抬升规则故意保守：每多一个独立来源 +0.1，单次最多 +0.2，封顶 0.85；
 * 只升不降——降信任是裁决入口（--reject）的事，自动流程不该越权。
 */

import { norm } from './experience-store.js';

export const CORROBORATION_DEFAULTS = Object.freeze({
  step: 0.1,     // 每多一个独立来源加多少
  maxBoost: 0.2, // 单次最多加多少
  cap: 0.85,     // 自动抬升的信任上限（再往上只能人工裁决）
  floor: 0.7,    // 单来源风险清单的信任下限
  minTags: 2     // 没有相同标题时，tags 至少重合几个才算"同一件事"
});

/** 来源身份：能区分"谁说的"。同 host 的多个页面算一个来源，同一种 kind 也算一个。 */
export function identityOf(source) {
  const ref = String(source?.ref || '').trim();
  const kind = String(source?.kind || '').trim() || 'unknown';
  if (ref) {
    try {
      const u = new URL(ref);
      return `${kind}:${u.host}`;
    } catch {
      // 不是 URL 的 ref（比如文件名、会话 id）就按原文前 80 字取身份
      return `${kind}:${ref.slice(0, 80)}`;
    }
  }
  if (kind === 'unknown') return '';
  return `kind:${kind}`;
}

function tagsOf(item) {
  const t = item?.tags;
  if (Array.isArray(t)) return t.map((x) => String(x).trim()).filter(Boolean);
  if (typeof t === 'string') return t.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

/** 两条是不是在说同一件事：标题归一后相同，或 tags 重合到 minTags 个。 */
export function sameFact(a, b, { minTags = CORROBORATION_DEFAULTS.minTags } = {}) {
  const ta = norm(a?.title || '');
  const tb = norm(b?.title || '');
  if (ta && tb && ta === tb) return true;
  const sa = new Set(tagsOf(a));
  const sb = new Set(tagsOf(b));
  if (!sa.size || !sb.size) return false;
  let hit = 0;
  for (const x of sa) if (sb.has(x)) hit += 1;
  return hit >= Math.max(1, minTags);
}

/**
 * 一条经验有几个独立来源在说同一件事，以及建议抬到多少。
 * @returns {{n:number, keys:string[], boost:number, baseTrust:number|null, nextTrust:number|null}}
 */
export function corroborationOf(item, pool = [], opts = {}) {
  const conf = { ...CORROBORATION_DEFAULTS, ...opts };
  const own = identityOf(item?.source);
  const keys = new Set();
  if (own) keys.add(own);
  for (const other of pool) {
    if (!other || other.id === item?.id) continue;
    if (!sameFact(item, other, conf)) continue;
    const k = identityOf(other.source);
    if (!k) continue;
    // 自己这条没有可用身份时，也不能把别人的身份算成"印证"——那等于凭空造来源
    if (own) keys.add(k);
  }
  const n = own ? keys.size : 0;
  const boost = n >= 2 ? Math.min(conf.maxBoost, conf.step * (n - 1)) : 0;
  const baseTrust = Number.isFinite(Number(item?.source?.trust)) ? Number(item.source.trust) : null;
  const nextTrust = baseTrust === null ? null : Math.min(conf.cap, baseTrust + boost);
  return { n, keys: [...keys], boost, baseTrust, nextTrust };
}

/**
 * 写入热路径用：同一做法被**另一个来源**再印证一次，才抬来源信任。
 * 同一个 host 再抓一遍只是"同一张嘴说第二遍"，不动 trust——这是这条规则的全部意义。
 * @returns {{boosted:boolean, before:number|null, after:number|null, reason:string}}
 */
export function bumpTrustOnCorroboration(item, incomingSource, opts = {}) {
  const conf = { ...CORROBORATION_DEFAULTS, ...opts };
  const prev = identityOf(item?.source);
  const next = identityOf(incomingSource);
  const raw = Number(item?.source?.trust);
  const before = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : null;
  if (!prev || !next) return { boosted: false, before, after: null, reason: '来源身份不足，不算印证' };
  if (prev === next) return { boosted: false, before, after: null, reason: '同来源二次印证，不抬信任' };
  const base = before === null ? 0.5 : before;
  const after = Math.round(Math.min(conf.cap, base + conf.step) * 100) / 100;
  if (after <= base) return { boosted: false, before: base, after: base, reason: '已到自动抬升上限' };
  return { boosted: true, before: base, after, reason: `${prev} ⊕ ${next}` };
}

/** 单来源却高信任：没人印证过，却被当成很可信的东西用。只报告，不自动改。 */
export function singleSourceHighTrust(items = [], opts = {}) {
  const conf = { ...CORROBORATION_DEFAULTS, ...opts };
  const out = [];
  for (const it of items) {
    const c = corroborationOf(it, items, conf);
    if (c.n > 1) continue; // 有一个独立来源就不算"没人印证"；连身份都没有（n=0）同样算风险
    const trust = Number(it?.source?.trust);
    if (Number.isFinite(trust) && trust >= conf.floor) {
      out.push({ id: it.id, title: it.title, layer: it.layer, trust, key: c.keys[0] || '' });
    }
  }
  return out;
}

/** 面板/脚本用：全库扫一遍，给出可抬升清单与风险清单。 */
export function scanCorroboration(items = [], opts = {}) {
  const conf = { ...CORROBORATION_DEFAULTS, ...opts };
  const candidates = [];
  for (const it of items) {
    const c = corroborationOf(it, items, conf);
    if (c.boost > 0 && c.nextTrust !== null && c.nextTrust > c.baseTrust) {
      candidates.push({ id: it.id, title: it.title, layer: it.layer, ...c });
    }
  }
  return {
    total: items.length,
    candidates,
    risky: singleSourceHighTrust(items, conf),
    boostedTrust: candidates.reduce((s, c) => s + (c.nextTrust - c.baseTrust), 0)
  };
}