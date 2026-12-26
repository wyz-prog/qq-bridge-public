// adr-relink 的纯函数部分（2026-12-21）。
//
// 为什么要有它：ADR 的「关联：」行写的是**写那篇时的路径**。src 一搬家（`01c2f3e` 把 20 个
// 顶层文件按域切走），60 多处关联就全指向空气，决策文档判据每天红一遍；而 ADR 是历史记录，
// 不该为了搬家去改正文逻辑。这里按「同名文件唯一命中就算搬家」把路径对齐，
// 歧义/零命中的留给人工——不猜。
//
// 只做同域搬家推断（src/ scripts/ docs/ 三个前缀），跨域不猜：
// 一个 experience-graph.js 从 src/ 挪到 src/experience/ 是搬家，挪到 plugins/ 就得人看。

import { isRelatedPath } from './adr-related.mjs';

const DOMAINS = ['src/', 'scripts/', 'docs/'];

const base = (p) => p.slice(p.lastIndexOf('/') + 1);

/** 只对同域、无反引号通配的路径做推断 */
export function inferDomain(p) {
  if (!isRelatedPath(p)) return null;
  return DOMAINS.find((d) => p.startsWith(d)) || null;
}

/**
 * 在现行文件清单里找搬家后的位置。
 * @param {string} oldPath  ADR 里写的旧路径
 * @param {(p:string)=>boolean} exists 现行树里是否存在
 * @param {string[]} files 现行树里的文件清单（相对 ROOT，正斜杠）
 * @returns {{to?:string, reason?:'missing'|'ambiguous', candidates?:string[]}}
 */
export function resolveMovedPath(oldPath, exists, files) {
  const p = String(oldPath || '').trim();
  if (!p) return { reason: 'missing' };
  const domain = inferDomain(p);
  if (!domain) return { reason: 'missing' };
  if (exists(p)) return { to: p };
  const name = base(p);
  const hits = files.filter((f) => f.startsWith(domain) && base(f) === name);
  if (hits.length === 1) return { to: hits[0] };
  if (hits.length > 1) return { reason: 'ambiguous', candidates: hits.slice(0, 5) };
  return { reason: 'missing' };
}

/**
 * 把一篇 ADR 正文里的「关联：」行按现行路径对齐。
 * 只动「关联：」那一行，其他正文一个字不改（历史记录不回溯）。
 */
export function relinkAdrText(text, resolve) {
  const changed = [];
  const unresolved = [];
  const out = String(text || '').replace(/^(-\s*关联：.*)$/gm, (line) => {
    return line.replace(/`([^`]+)`/g, (whole, raw) => {
      const p = raw.trim();
      if (!isRelatedPath(p)) return whole;
      const r = resolve(p);
      if (r.to && r.to !== p) {
        changed.push({ from: p, to: r.to });
        return '`' + r.to + '`';
      }
      if (!r.to) unresolved.push({ from: p, reason: r.reason, candidates: r.candidates || [] });
      return whole;
    });
  });
  return { text: out, changed, unresolved };
}
