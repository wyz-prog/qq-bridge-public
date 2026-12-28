// 算每个函数「引用到函数外」的名字（自由变量），用来决定下一个抽谁。
//
// 背景：bridge.js 的 main() 一个函数 36,946 行、内部 1,265 个声明靠闭包互通。
// 抽模块不能按业务切，只能按耦合度切。自由变量 = 0 的簇搬出去只需一行 import，
// 调用点一个都不用改；自由变量 20+ 的簇得先设计边界。
//
// 用法：
//   node scripts/analyze-free-vars.mjs                 # 全文件，列出 ≥60 行且自由变量 ≤2 的
//   node scripts/analyze-free-vars.mjs 23855 24464     # 只看这个行区间，按体量排序
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'espree';
import * as eslintScope from 'eslint-scope';

const ROOT = path.resolve(import.meta.dirname, '..');
const [from, to] = process.argv.slice(2).map(Number);
const file = path.join(ROOT, 'src', 'bridge.js');
const src = fs.readFileSync(file, 'utf8');
const ast = parse(src, { ecmaVersion: 2024, sourceType: 'module', loc: true, range: true });
const sm = eslintScope.analyze(ast, { ecmaVersion: 2024, sourceType: 'module' });

const GLOBALS = new Set(['console', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Set', 'Map',
  'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RangeError', 'RegExp', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'setTimeout',
  'setInterval', 'clearTimeout', 'clearInterval', 'setImmediate', 'clearImmediate', 'Buffer', 'process', 'URL', 'URLSearchParams',
  'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'structuredClone', 'fetch', 'require', 'module', 'exports',
  '__dirname', '__filename', 'global', 'globalThis', 'undefined', 'NaN', 'Infinity', 'Symbol', 'BigInt', 'Proxy', 'Reflect', 'queueMicrotask']);

const fns = [];
(function walk(n) {
  if (!n || typeof n.type !== 'string') return;
  if (n.type === 'FunctionDeclaration' && n.id) fns.push({ node: n, name: n.id.name });
  else if ((n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') && n.parent_assign) fns.push({ node: n, name: n.parent_assign });
  for (const k of Object.keys(n)) {
    if (k === 'parent' || k === 'parent_assign') continue;
    const v = n[k];
    if (Array.isArray(v)) v.forEach((c) => { if (c && typeof c.type === 'string') { c.parent_assign = (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init === c) ? n.id.name : n.parent_assign; walk(c); } });
    else if (v && typeof v.type === 'string') { v.parent_assign = (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init === v) ? n.id.name : n.parent_assign; walk(v); }
  }
})(ast);

const report = [];
for (const f of fns) {
  const sc = sm.acquire(f.node, true);
  if (!sc) continue;
  const free = new Set();
  for (const ref of sc.through) if (!GLOBALS.has(ref.identifier.name)) free.add(ref.identifier.name);
  report.push({
    name: f.name, line: f.node.loc.start.line, end: f.node.loc.end.line,
    len: f.node.loc.end.line - f.node.loc.start.line + 1, free: [...free],
  });
}

let rows = report;
if (Number.isFinite(from) && Number.isFinite(to)) {
  rows = rows.filter((r) => r.line >= from && r.line <= to).sort((a, b) => b.len - a.len);
  const total = rows.reduce((s, r) => s + r.len, 0);
  const avg = rows.length ? (rows.reduce((s, r) => s + r.free.length, 0) / rows.length).toFixed(1) : 0;
  console.log(`${from}-${to}：${rows.length} 个函数 / ${total} 行，平均自由变量 ${avg}`);
} else {
  rows = rows.filter((r) => r.len >= 60 && r.free.length <= 2).sort((a, b) => b.len - a.len);
  console.log(`全文件 ${report.length} 个声明；下面列出 ≥60 行且自由变量 ≤2 的（可零成本搬走）：`);
}
for (const r of rows) console.log(`  L${r.line} ${String(r.len).padStart(4)}行 ${r.name}  自由${r.free.length}: ${r.free.slice(0, 10).join(',')}`);