#!/usr/bin/env node
// 看某个大函数"里面"有哪些子函数、各自要带多少东西（2026-12-12）
//
// 为什么不用 bridge-map 的 --deps：它只解析 main 的第一层声明，子函数引用兄弟函数时
// 那个名字根本不在清单里 —— 于是依赖数被低估，搬的时候才发现漏了几十个。
//
// 这里用 eslint-scope 做真正的词法作用域分析：对一个函数作用域，`scope.through` 就是
// "在这个作用域链里找不到、要往外拿"的引用。要建 ctx 的，就是这一串。
//
// 用法：
//   node scripts/bridge-inside.mjs --fn=startConsoleServer
//   node scripts/bridge-inside.mjs --fn=startConsoleServer --min=40
//   node scripts/bridge-inside.mjs --fn=startConsoleServer --for=某子函数名   # 只要这一个的依赖清单

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
const FILE = path.join(ROOT, 'src', 'bridge.js');
const code = fs.readFileSync(FILE, 'utf8');

let espree;
for (const rel of ['espree/dist/espree.cjs', 'espree/dist/espree.js']) {
  const p = path.join(ROOT, 'node_modules', ...rel.split('/'));
  if (fs.existsSync(p)) { espree = require(p); break; }
}
if (!espree) { console.error('没装 espree'); process.exit(2); }
const eslintScope = require('eslint-scope');

const ast = espree.parse(code, { ecmaVersion: 2023, sourceType: 'module', loc: true, range: true });
const sm = eslintScope.analyze(ast, { ecmaVersion: 2023, sourceType: 'module' });
const lineOf = (pos) => code.slice(0, pos).split('\n').length;

const argv = process.argv.slice(2);
const fnName = (argv.find((a) => a.startsWith('--fn=')) || '--fn=').slice(5);
const minLines = Number((argv.find((a) => a.startsWith('--min=')) || '--min=1').slice(6));
const onlyFor = (argv.find((a) => a.startsWith('--for=')) || '').slice(6) || null;

// 找到目标函数的 scope：它可能嵌在 main() 里面，所以要从全局往下递归找
const target = (() => {
  let hit = null;
  const scan = (scope) => {
    if (hit) return;
    if (scope.block?.id?.name === fnName
      && (scope.block.type === 'FunctionDeclaration' || scope.block.type === 'FunctionExpression')) {
      hit = scope;
      return;
    }
    scope.childScopes.forEach(scan);
  };
  scan(sm.globalScope);
  return hit;
})();
if (!target) { console.error(`没找到函数 ${fnName} 的作用域`); process.exit(2); }

// 子作用域 = 里面声明的函数
const rows = [];
const collect = (scope, depth) => {
  for (const child of scope.childScopes) {
    const node = child.block;
    if (node && (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression')) {
      const name = node.id?.name || node.parent?.id?.name || '(anonymous)';
      const start = lineOf(node.range[0]);
      const end = lineOf(node.range[1]);
      const lines = end - start + 1;
      // through：这个作用域链里拿不到、要往外要的名字
      const need = [...new Set(child.through.map((r) => r.identifier.name))].sort();
      rows.push({ name, start, end, lines, need, depth });
    }
    collect(child, depth + 1);
  }
};
collect(target, 0);

// 只要"直接子级"（depth 0）之外的也算进来，但排序先看整体
rows.sort((a, b) => b.lines - a.lines);

if (onlyFor) {
  const r = rows.find((x) => x.name === onlyFor);
  if (!r) { console.error(`里面没有叫 ${onlyFor} 的函数`); process.exit(2); }
  console.log(`${r.name}  ${r.start}-${r.end}（${r.lines} 行），要备 ${r.need.length} 个名字：`);
  console.log(r.need.join(', '));
  process.exit(0);
}

const shown = rows.filter((r) => r.lines >= minLines);
console.log(`${fnName} 里的函数 ${rows.length} 个（≥${minLines} 行 ${shown.length} 个）\n`);
console.log('行数 / 要备名字数 / 位置 / 名字');
for (const r of shown.slice(0, 30)) {
  console.log(`${String(r.lines).padStart(6)} ${String(r.need.length).padStart(8)}  ${r.start}-${r.end}  ${'  '.repeat(r.depth)}${r.name}`);
}
console.log('\n选刀口的判据：行数大、要备名字少、并且不写外层变量（--for=<名字> 看清单有没有 = 号左边那些）。');