#!/usr/bin/env node
/**
 * free-vars-range.mjs — 搬模块前先算："这个行区间里的代码，需要从外面 import 谁"。
 *
 * 为什么需要它：`codemod-extract.mjs` 只负责"把块搬走 + 插一行 import"，它不知道那行 import
 * 里该写哪些名字。名字少了 → 运行期才炸（12-11 搬 life-line 时 `crypto` 就是这么漏的，
 * 语法检查全过，跑测试才报 `crypto.createHash is not a function`）；名字多了 → ESLint
 * `no-unused-vars` 直接红。靠人肉扫几百行去凑名单，迟早漏。
 *
 * 用法：
 *   node scripts/free-vars-range.mjs src/life/life-line-lib.js 240 980
 *   node scripts/free-vars-range.mjs src/life/life-line-lib.js 240 980 --import-from=./life-line-core.js
 *
 * 输出：区间内引用、但定义在区间外的名字，按来源分组（导入 / 顶层声明 / 全局）。
 * 带 `--import-from` 时直接把一行 `import { ... } from '<值>';` 打出来，复制即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'espree';
import * as eslintScope from 'eslint-scope';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const fileArg = argv.find((a) => !a.startsWith('--'));
const [fromLine, toLine] = argv.filter((a) => /^\d+$/.test(a)).map(Number);
const importFrom = (argv.find((a) => a.startsWith('--import-from=')) || '').split('=')[1] || '';

if (!fileArg || !fromLine || !toLine) {
  console.error('用法：node scripts/free-vars-range.mjs <文件> <起始行> <结束行> [--import-from=./x.js]');
  process.exit(2);
}
const file = path.resolve(ROOT, fileArg);
const src = fs.readFileSync(file, 'utf8');
const ast = parse(src, { ecmaVersion: 2024, sourceType: 'module', loc: true, range: true });
const sm = eslintScope.analyze(ast, { ecmaVersion: 2024, sourceType: 'module' });

const lineOf = (offset) => src.slice(0, offset).split('\n').length;
const inRange = (offset) => {
  const ln = lineOf(offset);
  return ln >= fromLine && ln <= toLine;
};

const groups = { import: [], top: [], global: [] };
for (const scope of sm.scopes) {
  for (const variable of scope.variables) {
    const def = variable.defs[0];
    if (def && inRange(def.name.range[0])) continue;           // 定义就在区间里，不算自由
    for (const ref of variable.references) {
      if (!inRange(ref.identifier.range[0])) continue;
      if (!def) { groups.global.push(variable.name); break; }
      const parent = def.node?.parent;
      const isImport = def.type === 'ImportBinding' || parent?.type === 'ImportDeclaration';
      (isImport ? groups.import : groups.top).push(variable.name);
      break;
    }
  }
}
const uniq = (a) => [...new Set(a)].sort();
for (const [k, label] of [['import', '来自 import'], ['top', '来自本文件顶层声明'], ['global', '全局（不用 import）']]) {
  const list = uniq(groups[k]);
  if (list.length) console.log(`【${label}】${list.length} 个\n  ${list.join(', ')}`);
}
const need = uniq([...groups.import, ...groups.top]);
if (importFrom) {
  console.log(`\n【可直接用的 import 行】\nimport { ${need.join(', ')} } from '${importFrom}';`);
}