#!/usr/bin/env node
// 导入名 ⇄ 导出名 对账回归（2026-12-21）
// 防复发：`scripts/check-import-resolution.mjs` 的「导出名对账」这一段必须真的能判出
// `SyntaxError: The requested module ... does not provide an export named 'X'` 这一类，
// 而且不能把 `export * from` 链、CJS 目标、字面量里的反引号误判成红。
// import-exports-gate: self-fixtures —— 本文件里的 '../scripts/x.mjs' 都是内存夹具，不查。

import assert from 'node:assert/strict';
import { findBadNamedImports, exportNamesOf, moduleSurface } from './lib/import-exports.mjs';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

const make = (files) => {
  const known = new Set(Object.keys(files));
  return { known, read: (p) => (p in files ? files[p] : null) };
};

check('导出名缺失 → 判红（复现 CI 那一条）', () => {
  const env = make({
    'scripts/test-x.mjs': `import { mcpEntries } from '../scripts/setup.mjs';\n`,
    'scripts/setup.mjs': `export function mcpEntriesX() {}\n`,
  });
  const problems = findBadNamedImports({ files: ['scripts/test-x.mjs'], ...env });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, 'mcpEntries');
  assert.equal(problems[0].dep, 'scripts/setup.mjs');
});

check('导出名对上 → 不报', () => {
  const env = make({
    'scripts/test-x.mjs': `import { mcpEntries } from '../scripts/setup.mjs';\n`,
    'scripts/setup.mjs': `export function mcpEntries() {}\n`,
  });
  assert.deepEqual(findBadNamedImports({ files: ['scripts/test-x.mjs'], ...env }), []);
});

check('export * 链能穿透；链上有不认识的目标就不猜', () => {
  const env = make({
    'scripts/a.mjs': `import { deep } from './barrel.mjs';\n`,
    'scripts/barrel.mjs': `export * from './inner.mjs';\n`,
    'scripts/inner.mjs': `export const deep = 1;\n`,
  });
  assert.deepEqual(findBadNamedImports({ files: ['scripts/a.mjs'], ...env }), []);
  const blocked = make({
    'scripts/a.mjs': `import { deep } from './barrel.mjs';\n`,
    'scripts/barrel.mjs': `export * from 'some-npm-pkg';\n`,
  });
  assert.deepEqual(findBadNamedImports({ files: ['scripts/a.mjs'], ...blocked }), []);
});

check('CJS 目标不判（module.exports 的具名导出没法静态确定全貌）', () => {
  const env = make({
    'scripts/a.mjs': `import { anything } from './legacy.cjs';\n`,
    'scripts/legacy.cjs': `module.exports = { anything() {} };\n`,
  });
  assert.deepEqual(findBadNamedImports({ files: ['scripts/a.mjs'], ...env }), []);
});

check('默认导入对账', () => {
  const env = make({
    'scripts/a.mjs': `import helper from './b.mjs';\n`,
    'scripts/b.mjs': `export const helper = 1;\n`,
  });
  const problems = findBadNamedImports({ files: ['scripts/a.mjs'], ...env });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].kind, 'default');
  const ok = make({
    'scripts/a.mjs': `import helper from './b.mjs';\n`,
    'scripts/b.mjs': `export default function helper() {}\n`,
  });
  assert.deepEqual(findBadNamedImports({ files: ['scripts/a.mjs'], ...ok }), []);
});

check('字符类里带反引号的真实代码不吃掉后文（正则会误报 149 条那个坑）', () => {
  const text = [
    "export function clean(name) {",
    "  return String(name).replace(/[「」『』\"'`]/g, '').trim();",
    '}',
    'export function later() {}',
  ].join('\n');
  const surface = moduleSurface(text);
  assert.deepEqual([...surface.exports].sort(), ['clean', 'later']);
});

check('残缺代码不抛异常；导出面读不全时按 fail closed 判（宁可红一次，别静默放过）', () => {
  const env = make({
    'scripts/broken.mjs': 'export function (\n',
    'scripts/a.mjs': `import { x } from './broken.mjs';\n`,
  });
  const problems = findBadNamedImports({ files: ['scripts/a.mjs', 'scripts/broken.mjs'], ...env });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, 'x');
});

check('exportNamesOf 遇到自引用不无限递归', () => {
  const env = make({ 'scripts/self.mjs': `export * from './self.mjs';\nexport const a = 1;\n` });
  const names = exportNamesOf('scripts/self.mjs', env);
  assert.ok(names.has('a'));
});

console.log(`\n导入名/导出名对账：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
