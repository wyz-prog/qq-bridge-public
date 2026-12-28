#!/usr/bin/env node
// extract-cluster.mjs —— 按「符号簇」从巨石文件里搬代码（v1）
//
// 与 extract-block.mjs（按行号段搬）的区别：这里以「符号」为单位，
// 自动算出搬迁一个符号必须连带哪些顶层定义，避免手算依赖漏搬。
//
// 用法：
//   node scripts/extract-cluster.mjs --scan [--min-lines=15] [--max-deps=8] [--top=40]
//   node scripts/extract-cluster.mjs --plan --symbols=a,b,c
//   node scripts/extract-cluster.mjs --apply --symbols=a,b,c --out=src/x.js [--no-closure]
//
// 参数：
//   --file=src/bridge.js   源文件（默认 src/bridge.js）
//   --symbols=a,b,c        种子符号（函数名 / 顶层 const 名）
//   --closure=1            是否自动带上依赖闭包（默认 1；--no-closure 关闭）
//   --out=src/x.js         apply 时的目标模块
//   --apply                真写文件（默认只打印计划）
//
// 输出口径：
//   external.deps   需要一并搬走的 bridge.js 顶层定义
//   external.imports 需要在新模块里补的 import（来自 bridge.js 顶部 import 表）
//   lines           预计减少的行数

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd());

function arg(name, def = null) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  if (hit === `--${name}`) return true;
  return hit.slice(name.length + 3);
}

const FILE = String(arg('file', 'src/bridge.js'));
const SRC_PATH = path.isAbsolute(FILE) ? FILE : path.join(ROOT, FILE);

// ── 词法扫描：跳过字符串 / 模板串 / 注释 / 正则，只数真实括号 ──────────
function scanBraces(src) {
  const n = src.length;
  const depthAtLine = new Array(n);
  let depth = 0;
  let state = 'normal';
  let prevSig = '';
  let i = 0;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '\n') {
      depthAtLine[i] = depth;
      i++;
      if (state === 'line') state = 'normal';
      continue;
    }
    depthAtLine[i] = depth;
    if (state === 'normal') {
      if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && c2 === '*') { state = 'block'; i += 2; continue; }
      if (c === "'") { state = 'sq'; i++; continue; }
      if (c === '"') { state = 'dq'; i++; continue; }
      if (c === '`') { state = 'tpl'; i++; continue; }
      if (c === '/') {
        // 正则 vs 除号
        const isRegexPos = !/[\w$)\]]/.test(prevSig);
        if (isRegexPos) { state = 're'; i++; continue; }
        prevSig = c; i++; continue;
      }
      if (c === '{' || c === '(' || c === '[') { depth++; prevSig = c; i++; continue; }
      if (c === '}' || c === ')' || c === ']') { depth--; prevSig = c; i++; continue; }
      if (!/\s/.test(c)) prevSig = c;
      i++; continue;
    }
    if (state === 'line') { i++; continue; } // 到 \n 已经在上面复位
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'normal'; i += 2; continue; }
      i++; continue;
    }
    if (state === 'sq' || state === 'dq') {
      const q = state === 'sq' ? "'" : '"';
      if (c === '\\') { i += 2; continue; }
      if (c === q) { state = 'normal'; }
      i++; continue;
    }
    if (state === 'tpl') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { state = 'normal'; }
      i++; continue;
    }
    if (state === 're') {
      if (c === '\\') { i += 2; continue; }
      if (c === '[') { state = 'recls'; }
      else if (c === '/') { state = 'normal'; prevSig = '/'; }
      i++; continue;
    }
    if (state === 'recls') {
      if (c === '\\') { i += 2; continue; }
      if (c === ']') state = 're';
      i++; continue;
    }
    i++;
  }
  return depthAtLine;
}

const src = fs.readFileSync(SRC_PATH, 'utf8');
const lineStarts = [0];
for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
const depthAtLine = scanBraces(src);

// POS 的「结构深度」：深度只统计 { ( [，字符串内不计
function depthAt(pos) { return depthAtLine[pos] ?? 0; }

// ── 顶层定义表 ───────────────────────────────────────────────
const DEF_RE = [
  { re: /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/, kind: 'const' },
];

const defs = new Map(); // name -> { name, kind, startPos, endPos, startLine, endLine, text }
const order = [];

{
  const lines = src.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const startPos = lineStarts[li];
    if (depthAt(startPos) !== 0) { continue; }
    let hit = null;
    for (const d of DEF_RE) { const m = d.re.exec(line); if (m) { hit = { name: m[1], kind: d.kind }; break; } }
    if (!hit) continue;
    // 求结束：深度回到 0 且该行以 } 或 ; 收尾
    let li2 = li;
    let endPos = startPos;
    for (; li2 < lines.length; li2++) {
      const s = lineStarts[li2];
      const e = s + lines[li2].length;
      const trimmed = lines[li2].replace(/\s+$/, '');
      const dEnd = depthAt(e);
      const endsBody = /[};]$/.test(trimmed) || /^\}\s*;?$/.test(trimmed.trim());
      if (li2 > li && dEnd === 0 && endsBody) { endPos = e; break; }
      if (li2 === li && dEnd === 0 && /;\s*$/.test(trimmed) && !/=\s*[{([]/.test(line)) { endPos = e; break; }
      endPos = e;
    }
    if (defs.has(hit.name)) continue;
    defs.set(hit.name, {
      name: hit.name,
      kind: hit.kind,
      startPos, endPos,
      startLine: li + 1,
      endLine: li2 + 1,
      text: src.slice(startPos, endPos),
    });
    order.push(hit.name);
  }
}

// 把紧贴定义上方的注释块并入定义（否则搬完会在源文件里留下孤儿 JSDoc）
{
  const lines = src.split('\n');
  for (const d of defs.values()) {
    let li = d.startLine - 2; // 0-based 的上一行
    let first = d.startLine - 1;
    let sawBlockEnd = false;
    while (li >= 0) {
      const t = lines[li].trim();
      const isComment = t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
      const isBlank = t === '';
      // 分隔线属于版面，不属于定义（搬走会让源文件失去小节标题）
      if (/^\/\/\s*[─━=]{2,}/.test(t)) break;
      if (isComment) { first = li; sawBlockEnd = true; li--; continue; }
      if (isBlank && sawBlockEnd) { li--; continue; }
      break;
    }
    if (first < d.startLine - 1) {
      d.startLine = first + 1;
      d.startPos = lineStarts[first];
      d.text = src.slice(d.startPos, d.endPos);
    }
  }
}

// ── import 表 ───────────────────────────────────────────────
const importNames = new Map(); // name -> import 语句原文
{
  const re = /^import\s+([\s\S]*?)\s+from\s+(['"][^'"]+['"])\s*;?/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    const clause = m[1];
    const stmt = m[0];
    const brace = /\{([\s\S]*?)\}/.exec(clause);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const nm = part.trim().split(/\s+as\s+/).pop().trim();
        if (nm) importNames.set(nm, stmt);
      }
    }
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause.trim());
    if (def && !brace) importNames.set(def[1], stmt);
  }
}

// ── 依赖计算 ───────────────────────────────────────────────
const BUILTIN = new Set([
  'Object', 'Array', 'JSON', 'Date', 'Promise', 'Set', 'Map', 'WeakMap', 'WeakSet', 'Math', 'String', 'Number',
  'Boolean', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'console', 'process', 'globalThis',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask', 'Buffer',
  'URL', 'URLSearchParams', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat', 'isNaN',
  'isFinite', 'structuredClone', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'fetch',
  'require', 'module', 'exports', 'undefined', 'NaN', 'Infinity', 'Symbol', 'Proxy', 'Reflect', 'BigInt',
  'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'const',
  'let', 'var', 'new', 'typeof', 'instanceof', 'in', 'of', 'this', 'super', 'class', 'extends', 'try',
  'catch', 'finally', 'throw', 'await', 'async', 'yield', 'delete', 'void', 'null', 'true', 'false',
]);

// 收集函数内声明的局部名（参数、const/let/var、内部 function、catch）
function localNames(text) {
  const out = new Set();
  let m;
  const fnRe = /function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  while ((m = fnRe.exec(text)) !== null) {
    out.add(m[1]);
    for (const p of m[2].split(',')) {
      const nm = p.trim().replace(/=.*$/, '').replace(/^\.\.\./, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) out.add(nm);
    }
  }
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = declRe.exec(text)) !== null) out.add(m[1]);
  const arrowRe = /\(([^()]*)\)\s*=>/g;
  while ((m = arrowRe.exec(text)) !== null) {
    for (const p of m[1].split(',')) {
      const nm = p.trim().replace(/=.*$/, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) out.add(nm);
    }
  }
  const singleArrow = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = singleArrow.exec(text)) !== null) out.add(m[1]);
  const catchRe = /catch\s*\(\s*([A-Za-z_$][\w$]*)/g;
  while ((m = catchRe.exec(text)) !== null) out.add(m[1]);
  const forOfRe = /for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = forOfRe.exec(text)) !== null) out.add(m[1]);
  return out;
}

// 剥离注释（保留字符串，避免把 URL 里的 // 当注释）
function stripComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const c2 = text[i + 1];
    if (c === '/' && c2 === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') { i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      // 字符串内容不算引用（否则 'face' / 'text' 会被当成标识符）
      const q = c; i++;
      while (i < n) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      out += q + q;
      continue;
    }
    out += c; i++;
  }
  return out;
}

function refsIn(text) {
  const code = stripComments(text);
  const locals = localNames(code);
  const out = new Set();
  const re = /[A-Za-z_$][\w$]*/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const name = m[0];
    const before = code.slice(Math.max(0, m.index - 2), m.index);
    if (before.endsWith('.') || before.endsWith('?.')) continue; // 属性访问
    if (locals.has(name)) continue;
    if (BUILTIN.has(name)) continue;
    // 对象字面量键：name: 前面是 { 或 ,
    const after = code.slice(m.index + name.length).match(/^\s*:/);
    const prevCh = code.slice(0, m.index).replace(/\s+$/, '').slice(-1);
    if (after && (prevCh === '{' || prevCh === ',')) continue;
    out.add(name);
  }
  return out;
}

function depsOf(name, seen = new Set()) {
  const d = defs.get(name);
  if (!d) return { defs: new Set(), imports: new Set() };
  const local = new Set();
  const imports = new Set();
  for (const ref of refsIn(d.text)) {
    if (defs.has(ref)) local.add(ref);
    else if (importNames.has(ref)) imports.add(ref);
  }
  const allDefs = new Set([name]);
  const allImports = new Set(imports);
  for (const n of local) {
    if (seen.has(n)) continue;
    seen.add(n);
    const sub = depsOf(n, seen);
    for (const x of sub.defs) allDefs.add(x);
    for (const x of sub.imports) allImports.add(x);
  }
  return { defs: allDefs, imports: allImports };
}

// ── 模式：scan ────────────────────────────────────────────────
if (arg('scan')) {
  const minLines = Number(arg('min-lines', 15));
  const maxDeps = Number(arg('max-deps', 8));
  const top = Number(arg('top', 40));
  const rows = [];
  for (const name of order) {
    const d = defs.get(name);
    const lines = d.endLine - d.startLine + 1;
    if (lines < minLines) continue;
    const cl = depsOf(name);
    const ext = [...cl.defs].filter((x) => x !== name);
    if (ext.length > maxDeps) continue;
    rows.push({ name, kind: d.kind, lines, at: `${d.startLine}-${d.endLine}`, deps: ext.length, depList: ext.slice(0, 6).join(','), imports: cl.imports.size });
  }
  rows.sort((a, b) => b.lines - a.lines);
  console.log(`候选簇（>=${minLines} 行，依赖<=${maxDeps}）共 ${rows.length} 个，显示前 ${top}：\n`);
  console.log('行数  行号          依赖  import  名称');
  for (const r of rows.slice(0, top)) {
    console.log(`${String(r.lines).padStart(4)}  ${r.at.padEnd(13)} ${String(r.deps).padStart(4)}  ${String(r.imports).padStart(6)}  ${r.name}${r.depList ? '  ← ' + r.depList : ''}`);
  }
  console.log('\n提示：把相邻的几行组成一簇，用 --plan --symbols=a,b,c 看合并后的闭包。');
  process.exit(0);
}

// ── 模式：plan / apply ──────────────────────────────────────
const symbolsRaw = arg('symbols', '');
const seeds = String(symbolsRaw).split(',').map((s) => s.trim()).filter(Boolean);
if (!seeds.length) {
  console.error('缺少 --symbols=a,b,c（或用 --scan 先找候选）');
  process.exit(1);
}
const missing = seeds.filter((s) => !defs.has(s));
if (missing.length) {
  console.error(`找不到这些顶层定义：${missing.join(', ')}`);
  process.exit(1);
}

const useClosure = arg('closure', '1') !== '0' && !process.argv.includes('--no-closure');
const cluster = new Set();
for (const s of seeds) {
  const cl = depsOf(s);
  for (const n of cl.defs) cluster.add(n);
  if (!useClosure) { cluster.clear(); for (const x of seeds) cluster.add(x); }
}

const members = [...cluster].map((n) => defs.get(n)).sort((a, b) => a.startPos - b.startPos);
const totalLines = members.reduce((a, m) => a + (m.endLine - m.startLine + 1), 0);

const allImports = new Map();
for (const m of members) {
  const cl = depsOf(m.name);
  for (const im of cl.imports) allImports.set(im, importNames.get(im));
}

const externalImports = [...allImports.entries()].filter(([n]) => !cluster.has(n));

console.log('══ 搬迁计划 ══\n');
console.log(`文件中顶层定义：${defs.size} 个`);
console.log(`簇成员 ${members.length} 个，合计 ${totalLines} 行\n`);
for (const m of members) {
  const tag = seeds.includes(m.name) ? '种子' : '闭包';
  console.log(`  [${tag}] ${m.name.padEnd(32)} ${String(m.endLine - m.startLine + 1).padStart(4)} 行  第 ${m.startLine}-${m.endLine} 行`);
}
console.log('');
const byStmt = new Map();
for (const [n, stmt] of externalImports) {
  if (!byStmt.has(stmt)) byStmt.set(stmt, []);
  byStmt.get(stmt).push(n);
}
if (byStmt.size === 0) console.log('新模块需要的 import：无（只依赖内建与簇内符号）');
else {
  console.log('新模块需要的 import：');
  for (const [stmt, names] of byStmt) {
    console.log(`  // 提供 ${names.join(', ')}`);
    console.log(`  ${stmt}`);
  }
}

if (!arg('apply')) {
  console.log('\n（干跑。加 --apply --out=src/xxx.js 才写文件）');
  process.exit(0);
}

const OUT = String(arg('out', ''));
if (!OUT) { console.error('--apply 需要 --out=src/xxx.js'); process.exit(1); }
const OUT_PATH = path.isAbsolute(OUT) ? OUT : path.join(ROOT, OUT);

// 生成模块内容
const header = [
  '// 由 scripts/extract-cluster.mjs 从 ' + path.basename(SRC_PATH) + ' 搬出',
  '// 簇：' + members.map((m) => m.name).join(', '),
  '',
];
const importBlock = [];
for (const [stmt] of byStmt) importBlock.push(stmt);
const bodyParts = [];
for (const m of members) {
  let text = m.text.replace(/\r\n/g, '\n');
  // 注释在前、定义在后：只给「第一个非注释非空行」补 export
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*(\/\/|\/\*|\*)/.test(ln) || ln.trim() === '') continue;
    lines[i] = ln.replace(/^export\s+/, '').replace(/^(async\s+function|function|class|const|let|var)\s+/, (s) => 'export ' + s);
    break;
  }
  text = lines.join('\n');
  bodyParts.push(text.trimEnd());
}
const outText = header.join('\n') + '\n' + (importBlock.length ? importBlock.join('\n') + '\n\n' : '') + bodyParts.join('\n\n') + '\n';

if (fs.existsSync(OUT_PATH)) {
  console.error(`目标已存在，拒绝覆盖：${OUT_PATH}`);
  process.exit(1);
}
fs.writeFileSync(OUT_PATH, outText, 'utf8');

// 从源文件删除（从后往前），并在原第一处插入 import
const bak = SRC_PATH + '.bak.extract-cluster';
fs.writeFileSync(bak, src, 'utf8');

const exportNames = members.map((m) => m.name);
const importLine = `import { ${exportNames.join(', ')} } from './${path.basename(OUT_PATH)}';`;

let next = src;
// 删除
for (const m of [...members].sort((a, b) => b.startPos - a.startPos)) {
  // 连带后面的空行
  let end = m.endPos;
  while (next[end] === '\n' || next[end] === '\r') end++;
  next = next.slice(0, m.startPos) + next.slice(end);
}
// 插入 import：最后一个顶层 import 之后
let insertAt = 0;
{
  const re = /^import[\s\S]*?from\s+['"][^'"]+['"];?[^\n]*\n/gm;
  let m;
  while ((m = re.exec(next)) !== null) insertAt = m.index + m[0].length;
  if (insertAt === 0) insertAt = 0;
}
next = next.slice(0, insertAt) + importLine + '\n' + next.slice(insertAt);
fs.writeFileSync(SRC_PATH, next, 'utf8');

console.log(`\n已写入 ${path.relative(ROOT, OUT_PATH)}（${outText.split('\n').length} 行）`);
console.log(`已从 ${path.basename(SRC_PATH)} 删除 ${members.length} 处定义`);
console.log(`已插入：${importLine}`);
console.log(`备份：${bak}`);
console.log(`\n源文件行数：${src.split('\n').length} → ${next.split('\n').length}`);