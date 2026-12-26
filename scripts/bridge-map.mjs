#!/usr/bin/env node
// bridge.js 拆分地图（2026-12-12）
//
// 为什么要有这个脚本：`bridge.js` 42k 行、`main()` 一个函数就占 39.5k 行（94%），
// 788 个函数全在它里面。靠"看行号、找一段像模块的代码"永远拆不动，前几轮就是
// 这么卡在"只堵不疏"上的。这里用 espree 精确解析出：
//   ① main 里每个函数的真实行数与**真实外部依赖**（只算来自 main / 模块作用域的名字，
//      console/JSON 这类全局不算）；
//   ② 哪些是"叶子"（依赖 ≤2，可以整块搬走，不需要 ctx）；
//   ③ 按首词归簇的体量，看哪一片值得先动。
//
// 用法：
//   node scripts/bridge-map.mjs            # 总览
//   node scripts/bridge-map.mjs --leaves   # 只列叶子
//   node scripts/bridge-map.mjs --deps <名字>  # 看某块的依赖清单（搬它要备哪些东西）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
// 两种写法都认：--file=src/x.js 与 --file src/x.js（人两种都会打，工具不该只认一种）。
const argOf = (n) => {
  const eq = argv.find((a) => a.startsWith(`${n}=`));
  if (eq) return eq.slice(n.length + 1);
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] || '' : '';
};
// --file=src/x.js 可以把地图扩到任意文件（默认 bridge.js）：同一种"哪块能整块搬"的问题，
// 不该只有 bridge.js 有答案。--fn=名字 指定锚点函数，不给就找 main，再没有就取最大的顶层函数。
const REL = argOf('--file') || 'src/bridge.js';
const SRC = path.isAbsolute(REL) ? REL : path.join(ROOT, REL);
const LABEL = path.relative(ROOT, SRC).split(path.sep).join('/');
const code = fs.readFileSync(SRC, 'utf8');
const lineOf = (pos) => code.slice(0, pos).split('\n').length;

// espree 是 eslint 的解析器，跟着 devDependencies 一起来；没装就老实说，不假装有数
let espree;
for (const rel of ['espree/dist/espree.cjs', 'espree/dist/espree.js']) {
  const p = path.join(ROOT, 'node_modules', ...rel.split('/'));
  if (fs.existsSync(p)) { espree = await import(pathToFileURL(p).href); break; }
}
if (!espree) {
  console.error('[bridge-map] 没装 espree（npm i -D eslint --ignore-scripts 会带上）。没有解析器就不出数，别用正则猜。');
  process.exit(2);
}

const ast = espree.parse(code, { ecmaVersion: 2023, sourceType: 'module', loc: true, range: true });
// 锚点：--fn 指定的 > main > 最大的顶层函数。文件里一个顶层函数都没有时不假装有。
const topFns = ast.body.filter((n) => n.type === 'FunctionDeclaration' && n.id?.name);
const fnName = argOf('--fn');
const sizeOf = (n) => lineOf(n.range[1]) - lineOf(n.range[0]) + 1;
let main = null;
if (fnName) main = topFns.find((n) => n.id.name === fnName) || null;
else main = topFns.find((n) => n.id.name === 'main') || topFns.sort((a, b) => sizeOf(b) - sizeOf(a))[0] || null;
if (fnName && !main) {
  console.error(`[bridge-map] ${LABEL} 里没有顶层函数 ${fnName}；现有：${topFns.map((n) => n.id.name).join(', ') || '（无）'}`);
  process.exit(2);
}
if (!main) {
  console.log(`${LABEL} ${code.split('\n').length} 行；没有顶层函数声明，只有 ${ast.body.length} 个顶层语句。`);
  console.log('这个文件不是"大函数套小函数"的形状，按块搬的意义不大；要看体量用 npm run test:coverage 之外，用 size-profile。');
  process.exit(0);
}
const ANCHOR = main.id.name;
// 没有 main() 时锚点是"最大的顶层函数"，但那未必是真正的热点（热点可能藏在类或对象字面量里）。
// 所以把前 5 大的顶层函数一并打出来，让人自己判断锚点选对没有，而不是信一个默认值。
const FALLBACK = !fnName && ANCHOR !== 'main';
if (FALLBACK) {
  const top5 = topFns.map((n) => ({ name: n.id.name, size: sizeOf(n) })).sort((a, b) => b.size - a.size).slice(0, 5);
  console.error(`[bridge-map] ${LABEL} 没有 main()，锚点取最大的顶层函数 ${ANCHOR}()。前 5 大顶层函数：`);
  for (const t of top5) console.error(`  ${String(t.size).padStart(5)}  ${t.name}()`);
  console.error(`  想指定别的：--fn=<名字>`);
}

// main 第一层声明（函数 / 类 / 变量）
const decls = new Map();
const moduleNames = new Set();
const addNode = (n) => {
  if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) decls.set(n.id.name, n);
  if (n.type === 'VariableDeclaration') {
    for (const d of n.declarations) {
      if (d.id.type === 'Identifier') decls.set(d.id.name, d);
      if (d.id.type === 'ObjectPattern') for (const p of d.id.properties) if (p.value?.type === 'Identifier') decls.set(p.value.name, p.value);
    }
  }
};
const walk = (node, depth = 0) => {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') { addNode(node); return; }
  if (/Function/.test(node.type)) return;
  if (/Statement|Declaration/.test(node.type)) addNode(node);
  for (const k of Object.keys(node)) {
    if (['loc', 'range', 'parent'].includes(k)) continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v.type === 'string') walk(v, depth + 1);
  }
};
main.body.body.forEach((s) => walk(s, 0));
for (const n of ast.body) {
  if (n === main) continue;
  if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) moduleNames.add(n.id.name);
  if (n.type === 'VariableDeclaration') for (const d of n.declarations) if (d.id.type === 'Identifier') moduleNames.add(d.id.name);
  if (n.type === 'ImportDeclaration') for (const s of n.specifiers) moduleNames.add(s.local.name);
}

const GLOBALS = new Set(['console', 'JSON', 'Math', 'Date', 'Number', 'String', 'Boolean', 'Object', 'Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'RegExp', 'Symbol', 'BigInt', 'Intl', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask', 'structuredClone', 'Buffer', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder', 'process', 'globalThis', 'fetch', 'AbortController', 'AbortSignal', 'arguments', 'undefined', 'NaN', 'Infinity']);

const depsOf = (fnNode) => {
  const declared = new Set();
  const refs = new Set();
  const pat = (p) => {
    if (!p) return;
    if (p.type === 'Identifier') declared.add(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((x) => pat(x.value || x.argument));
    else if (p.type === 'ArrayPattern') p.elements.forEach(pat);
    else if (p.type === 'AssignmentPattern') pat(p.left);
    else if (p.type === 'RestElement') pat(p.argument);
  };
  const visit = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if (/Function/.test(n.type)) {
      if (n.id?.name) declared.add(n.id.name);
      n.params.forEach(pat);
      if (n.body?.type === 'BlockStatement') n.body.body.forEach(visit); else visit(n.body);
      return;
    }
    if (n.type === 'VariableDeclarator') { pat(n.id); if (n.init) visit(n.init); return; }
    if (n.type === 'ClassDeclaration') { if (n.id) declared.add(n.id.name); return; }
    if (n.type === 'CatchClause' && n.param) pat(n.param);
    if (n.type === 'Identifier') { refs.add(n.name); return; }
    for (const k of Object.keys(n)) {
      if (['loc', 'range', 'parent'].includes(k)) continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v.type === 'string') visit(v);
    }
  };
  if (fnNode.body.type === 'BlockStatement') fnNode.body.body.forEach(visit); else visit(fnNode.body);
  return [...refs].filter((n) => !declared.has(n) && !GLOBALS.has(n) && (decls.has(n) || moduleNames.has(n))).sort();
};

const rows = [];
for (const [name, node] of decls) {
  if (node.type !== 'FunctionDeclaration') continue;
  rows.push({ name, size: lineOf(node.range[1]) - lineOf(node.range[0]) + 1, start: lineOf(node.range[0]), end: lineOf(node.range[1]), need: depsOf(node) });
}

if (argv.includes('--deps')) {
  const want = argv[argv.indexOf('--deps') + 1];
  const r = rows.find((x) => x.name === want);
  if (!r) { console.error(`[bridge-map] 没有叫 ${want} 的 ${ANCHOR} 内函数`); process.exit(2); }
  console.log(`${r.name}  ${r.start}-${r.end}（${r.size} 行），要备 ${r.need.length} 个依赖：`);
  console.log(r.need.join(', '));
  process.exit(0);
}

const leaves = rows.filter((r) => r.need.length <= 2 && r.size >= 40).sort((a, b) => b.size - a.size);
if (argv.includes('--leaves')) {
  console.log(`叶子（依赖≤2、≥40 行）${leaves.length} 个，合计 ${leaves.reduce((a, b) => a + b.size, 0)} 行`);
  for (const r of leaves) console.log(`${String(r.size).padStart(5)}  ${r.start}-${r.end}  ${r.name}  [${r.need.join(', ')}]`);
  process.exit(0);
}

const mainLines = lineOf(main.range[1]) - lineOf(main.range[0]) + 1;
console.log(`${LABEL} ${code.split('\n').length} 行；${ANCHOR}() ${lineOf(main.range[0])}-${lineOf(main.range[1])}（${mainLines} 行，占 ${(mainLines / code.split('\n').length * 100).toFixed(1)}%）`);
console.log(`${ANCHOR} 内第一层函数 ${rows.length} 个\n`);
console.log('行数 / 依赖 / 位置 / 名字');
for (const r of rows.sort((a, b) => b.size - a.size).slice(0, 12)) {
  console.log(`${String(r.size).padStart(6)} ${String(r.need.length).padStart(5)}  ${r.start}-${r.end}  ${r.name}`);
}
console.log(`\n可整块搬走、不需要 ctx 的叶子：${leaves.length} 个 / 合计 ${leaves.reduce((a, b) => a + b.size, 0)} 行`);
console.log('→ 结论：bridge 几乎没有"免费叶子"，想降体量必须按调用方向建 ctx（见 docs/bridge-拆分地图-20261212.md）');