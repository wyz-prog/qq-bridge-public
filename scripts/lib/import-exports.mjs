// ESM 具名导入 / 导出的静态对账（2026-12-21）
//
// 为什么要有它：CI 核心测试一直红在
//   `SyntaxError: The requested module '../scripts/setup-dsh.mjs' does not provide an export named 'mcpEntries'`
// —— 用例早入库，被测模块那一侧只把 `function mcpEntries()` 改成 `export function mcpEntries()`
// 留在了工作树。这类错在模块**加载期**就炸，整条核心测试步骤红，且本机永远复现不出来。
//
// 解析方式：自带词法扫描，不用正则猜、也不依赖第三方包。
//   - 正则猜的教训：`.replace(/[「」'"`]/g, '')` 这种字符类里带反引号的代码，会把后文整段
//     当成模板串吃掉，一版就报了 149 条假红。
//   - 依赖 acorn 的教训：干净检出（verify-head 的 worktree）里没有 node_modules，
//     `import 'acorn'` 直接 ERR_MODULE_NOT_FOUND —— 闸自己先红，反而挡住推送。
//   所以这里只做「够用」的扫描：跳过注释、字符串、正则字面量、模板串（换成占位符），
//   再把 import/export 语句抠出来。import 说明符永远是字符串字面量，不需要完整 AST。
//
// 口径：
//   - 只判相对路径（`./` `../`）；裸包名交给 node 自己。
//   - 目标模块没有任何 ESM 导出但写了 `module.exports` / `exports.x` → 当成 CJS，不判（不猜）。
//   - `export * from` 递归展开；展开链里有不认识的目标就整体放弃，不猜。
//   - 目标文件不存在 → 不在这里判（check-import-resolution.mjs 的断链那一段管）。

import fs from 'node:fs';
import path from 'node:path';

const EXTS = ['.js', '.mjs', '.cjs'];
const KEYWORDS_BEFORE_REGEX = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|await)$/;

// 只留代码：注释、字符串内容、正则字面量、模板串都不参与后续匹配。
// 字符串会保留引号占位（说明符要能取出来，所以字符串原样保留），模板串/正则换成占位符。
export function stripNonCode(src) {
  const s = String(src ?? '');
  const n = s.length;
  let out = '';
  let i = 0;
  const regexAllowed = () => {
    const tail = out.replace(/\s+$/, '');
    if (!tail) return true;
    if (/[([{,;:!&|?+\-*/%^~<>=]$/.test(tail)) return true;
    return KEYWORDS_BEFORE_REGEX.test(tail);
  };
  const skipString = (quote) => {
    let buf = quote;
    i += 1;
    while (i < n) {
      const ch = s[i];
      if (ch === '\\') { buf += s.slice(i, i + 2); i += 2; continue; }
      if (ch === quote) { buf += ch; i += 1; return buf; }
      if (ch === '\n') { buf += ch; i += 1; return buf; } // 未闭合字符串：按行断开，别吞掉后文
      buf += ch;
      i += 1;
    }
    return buf;
  };
  const skipTemplate = () => {
    i += 1;
    while (i < n) {
      const ch = s[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') { i += 1; return; }
      i += 1;
    }
  };
  const skipRegex = () => {
    i += 1;
    let inClass = false;
    while (i < n) {
      const ch = s[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '\n') return; // 不是正则，是除号：认输，原样留着
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) { i += 1; return; }
      i += 1;
    }
  };
  while (i < n) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i += 1; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i += 1; i += 2; out += ' '; continue; }
    if (c === '`') { skipTemplate(); out += '``'; continue; }
    if (c === "'" || c === '"') { out += skipString(c); continue; }
    if (c === '/' && regexAllowed()) { skipRegex(); out += '/re/'; continue; }
    out += c;
    i += 1;
  }
  return out;
}

function splitSpecifierNames(raw) {
  return String(raw ?? '')
    .split(',')
    .map((piece) => piece.trim())
    .filter(Boolean)
    .map((piece) => {
      const m = piece.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
      return m ? { imported: m[1], exported: m[2] ?? m[1] } : null;
    })
    .filter(Boolean);
}

// → { imports:[{spec, named:[{imported}]}], defaults:[spec], exports:Set, stars:[spec], cjs:boolean }
export function moduleSurface(text) {
  const code = stripNonCode(text);
  const exports = new Set();
  const stars = [];
  const imports = [];
  const defaults = [];
  const add = (name) => { if (name && name !== 'type') exports.add(name); };

  let m;
  // import ... from '...'
  const importRe = /import\s+([^;'"`]*?)\s+from\s*(['"])([^'"]+)\2/g;
  while ((m = importRe.exec(code)) !== null) {
    const clause = m[1];
    const spec = m[3];
    const braced = clause.match(/\{([\s\S]*)\}/);
    if (braced) {
      const named = splitSpecifierNames(braced[1]).map((x) => ({ imported: x.imported }));
      if (named.length) imports.push({ spec, named });
    }
    if (/(?:^|,)\s*[A-Za-z_$][\w$]*\s*(?:,|$)/.test(clause.trim()) && !/^\s*\{/.test(clause.trim())) defaults.push(spec);
  }
  // import '...'（副作用导入，不判）
  // export { a, b as c } [from '...']
  const exportListRe = /export\s*\{([^}]*)\}(?:\s*from\s*(['"])([^'"]+)\2)?/g;
  while ((m = exportListRe.exec(code)) !== null) {
    for (const x of splitSpecifierNames(m[1])) add(x.exported);
  }
  // export * from '...' / export * as ns from '...'
  const starAsRe = /export\s*\*\s*as\s+([\w$]+)\s*from/g;
  while ((m = starAsRe.exec(code)) !== null) add(m[1]);
  const starRe = /export\s*\*\s*from\s*(['"])([^'"]+)\1/g;
  while ((m = starRe.exec(code)) !== null) stars.push(m[2]);
  // export default
  if (/export\s+default\b/.test(code)) add('default');
  // export function/class/const/let/var
  const declRe = /export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([\w$]+)/g;
  while ((m = declRe.exec(code)) !== null) add(m[1]);
  // export const { a, b: c } = ...
  const destructRe = /export\s+(?:const|let|var)\s*\{([^}]*)\}/g;
  while ((m = destructRe.exec(code)) !== null) {
    for (const piece of String(m[1]).split(',')) {
      const namePart = piece.split(':').pop().trim().replace(/=.*$/, '').trim();
      if (/^[\w$]+$/.test(namePart)) add(namePart);
    }
  }
  const cjs = /(^|\n)\s*(?:module\.exports|exports\.[\w$]+\s*=)/.test(text);
  return { imports, defaults, exports, stars, cjs };
}

export function resolveRelative(fromFile, spec, known) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const tries = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => `${base}/index${e}`)];
  for (const t of tries) if (known.has(t)) return t;
  return null;
}

// 目标模块的最终导出名集合；返回 null = 不知道（CJS / 有解析不了的目标 / 读不到）
export function exportNamesOf(file, { read, known, seen = new Set() }) {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const text = read(file);
  if (text == null) return null;
  const surface = moduleSurface(text);
  if (surface.cjs) return null;
  const names = new Set(surface.exports);
  for (const spec of surface.stars) {
    if (!spec.startsWith('.')) return null;
    const dep = resolveRelative(file, spec, known);
    if (!dep) return null;
    const inner = exportNamesOf(dep, { read, known, seen });
    if (inner == null) return null;
    for (const nm of inner) names.add(nm);
  }
  return names;
}

// 主判定：给一批文件，返回「导入名对不上导出名」的问题
export function findBadNamedImports({ files, read, known, skip = () => false }) {
  const problems = [];
  for (const file of files) {
    if (skip(file)) continue;
    const text = read(file);
    if (text == null) continue;
    const surface = moduleSurface(text);
    const check = (spec, names, kind) => {
      if (!spec.startsWith('.')) return;
      const dep = resolveRelative(file, spec, known);
      if (!dep) return; // 断链交给 check-import-resolution.mjs 的解析那段
      const exported = exportNamesOf(dep, { read, known });
      if (exported == null) return;
      for (const nm of names) {
        if (!exported.has(nm)) problems.push({ file, spec, dep, name: nm, kind });
      }
    };
    for (const imp of surface.imports) check(imp.spec, imp.named.map((x) => x.imported), 'named');
    for (const spec of surface.defaults) check(spec, ['default'], 'default');
  }
  return problems;
}

export function defaultRead(root) {
  const cache = new Map();
  return (p) => {
    if (!cache.has(p)) {
      try { cache.set(p, fs.readFileSync(path.join(root, p), 'utf8')); } catch { cache.set(p, null); }
    }
    return cache.get(p);
  };
}
