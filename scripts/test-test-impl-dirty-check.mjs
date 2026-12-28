#!/usr/bin/env node
// impl-dirty-gate: self-fixtures
// test-impl-dirty-check 的回归：被测实现未入库/未暂存 → 必须拦。
// 本文件正文里写满 '../src/x.js' 这种假依赖，提交钩子里按上面的标记跳过（只查真代码位置）。
import assert from 'node:assert/strict';
import { analyze, extractRelativeSpecs } from './test-impl-dirty-check.mjs';

let pass = 0;
let fail = 0;
const cases = [];
const check = (name, fn) => cases.push([name, fn]);

const TEST = 'scripts/test-x.mjs';
const idx = (...ps) => new Set(ps);
const code = (...lines) => lines.join('\n');

check('相对 import 能抽出来，裸包名不算', () => {
  const specs = extractRelativeSpecs(code(
    "import a from '../src/a.js';",
    'import { b } from "../src/b.js";',
    "import c from 'node:fs';",
    "const d = await import('../src/d.js');",
    "const e = require('../src/e.js');",
  ));
  assert.deepEqual(specs.sort(), ['../src/a.js', '../src/b.js', '../src/d.js', '../src/e.js']);
});

check('注释与模板字符串里的 import 文本不算依赖', () => {
  const specs = extractRelativeSpecs(code(
    "// import x from '../src/ghost1.js';",
    '/* import y from "../src/ghost2.js"; */',
    "const fixture = `import z from '../src/ghost3.js';`;",
    "import real from '../src/real.js';",
  ));
  assert.deepEqual(specs, ['../src/real.js']);
});

check('依赖在工作树有未暂存改动、又没进本笔 → drift 拦住', () => {
  const problems = analyze({
    stagedTests: [TEST],
    stagedPaths: [TEST],
    indexPaths: idx(TEST, 'src/a.js'),
    dirtyPaths: new Set(['src/a.js']),
    readIndex: () => "import a from '../src/a.js';",
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].kind, 'drift');
  assert.equal(problems[0].dep, 'src/a.js');
});

check('依赖根本不在索引里 → missing 拦住（CI 拿不到这个文件）', () => {
  const problems = analyze({
    stagedTests: [TEST],
    stagedPaths: [TEST],
    indexPaths: idx(TEST),
    dirtyPaths: new Set(),
    readIndex: () => "import a from '../src/ghost.js';",
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].kind, 'missing');
});

check('依赖也在本笔暂存里 → 放行（索引版本就是新版本）', () => {
  const problems = analyze({
    stagedTests: [TEST],
    stagedPaths: [TEST, 'src/a.js'],
    indexPaths: idx(TEST, 'src/a.js'),
    dirtyPaths: new Set(['src/a.js']),
    readIndex: () => "import a from '../src/a.js';",
  });
  assert.equal(problems.length, 0);
});

check('依赖干净且在索引 → 放行', () => {
  const problems = analyze({
    stagedTests: [TEST],
    stagedPaths: [TEST],
    indexPaths: idx(TEST, 'src/a.js'),
    dirtyPaths: new Set(),
    readIndex: () => "import a from '../src/a.js';",
  });
  assert.equal(problems.length, 0);
});

check('省略扩展名也能解析到索引里的 .js', () => {
  const problems = analyze({
    stagedTests: [TEST],
    stagedPaths: [TEST],
    indexPaths: idx(TEST, 'src/a.js'),
    dirtyPaths: new Set(['src/a.js']),
    readIndex: () => "import a from '../src/a';",
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].dep, 'src/a.js');
});

for (const [name, fn] of cases) {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (error) {
    fail += 1;
    console.log(`  ✗ ${name} — ${error?.message ?? error}`);
  }
}
console.log(`\n被测实现未入库闸：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
