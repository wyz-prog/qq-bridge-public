// ADR「关联：」行的路径口径（2026-12-21 收口）。
//
// 之前这件小事的规则写在三个地方，各有细微差别，于是同一个 ADR 在本地判红、在 CI 判绿、
// 在 relink 里又被当成可搬家路径：
//   · scripts/checks/docs.mjs  —— 要求带域前缀，排除 `*`
//   · scripts/adr-audit.mjs    —— 只要是 .js/.md/... 就算，还要单独排除 state/logs/data
//   · scripts/adr-relink.mjs   —— 只看 src/scripts/docs 三个前缀
// 现在口径只留这一份：**带域前缀的相对路径才算链接**。`bridge.js`、`scanLayering()`、
// `.task-state/` 这类是代码名或运行态目录，不是「决策指向的文件」。

/** 认得的域前缀：写 ADR 时真正会去引用的那些目录 */
const DOMAIN_PREFIXES = ['src/', 'scripts/', 'docs/', 'plugins/', 'gen/', 'public/', '.githooks/', '.github/'];

/** 运行态目录：干净检出里必然不存在，指向它不是「脱钩」 */
const RUNTIME_PREFIXES = ['.task-state/', 'state/', 'logs/', 'data/'];

/** 一条「关联：」行里，哪些反引号内容是路径 */
export function isRelatedPath(p) {
  const s = String(p || '').trim();
  if (!s || s.includes('*')) return false;
  if (!/\.(js|mjs|cjs|json|md|yml|yaml)$/i.test(s)) return false;
  return DOMAIN_PREFIXES.some((d) => s.startsWith(d));
}

/** 从一篇 ADR 正文里抽「关联：」行的路径（去重、保序） */
export function relatedPaths(text) {
  const line = (String(text || '').match(/^-\s*关联：(.+)$/m) || [])[1] || '';
  const out = [];
  for (const m of line.matchAll(/`([^`]+)`/g)) {
    const p = m[1].trim();
    if (isRelatedPath(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

/** 运行态路径：不参与存在性判断 */
export function isRuntimePath(p) {
  return RUNTIME_PREFIXES.some((d) => String(p || '').startsWith(d));
}
