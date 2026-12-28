import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanSource, scanDir } from './lib/exitcode-check.mjs';

test('scanSource：test() 回调里硬写 exitCode → 报红', () => {
  const src = `import test from 'node:test';\ntest('x', () => {\n  process.exitCode = 1;\n});\n`;
  const r = scanSource(src, 'test-a.mjs');
  assert.equal(r.parsed, true);
  assert.equal(r.testCalls, 1);
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /test-a\.mjs:3/);
});

test('scanSource：先存 before 再还原 → 放行', () => {
  const src = `import test from 'node:test';\ntest('x', () => {\n  const before = process.exitCode;\n  try { /* ... */ } finally { process.exitCode = before; }\n});\n`;
  const r = scanSource(src, 'test-b.mjs');
  assert.equal(r.bad.length, 0);
});

test('scanSource：顶层（不在 test 内）写 exitCode → 放行（CLI 结尾统计是合法的）', () => {
  const src = `const fail = 0;\nconsole.log('done');\nprocess.exitCode = fail ? 1 : 0;\n`;
  const r = scanSource(src, 'test-c.mjs');
  assert.equal(r.testCalls, 0);
  assert.equal(r.bad.length, 0);
});

test('scanSource：describe 包裹的内层 it 也要查', () => {
  const src = `import { describe, it } from 'node:test';\ndescribe('d', () => {\n  it('i', () => {\n    process.exitCode = 0;\n  });\n});\n`;
  const r = scanSource(src, 'test-d.mjs');
  assert.equal(r.bad.length, 1);
});

test('scanSource：语法错的文件不抛异常，标记 parsed=false', () => {
  const r = scanSource('this is not js (((', 'test-e.mjs');
  assert.equal(r.parsed, false);
  assert.equal(r.bad.length, 0);
});

test('scanDir：只扫 test-*.mjs，且把文件名带进结果', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitcode-scan-'));
  fs.writeFileSync(path.join(dir, 'test-bad.mjs'), `import test from 'node:test';\ntest('x',()=>{ process.exitCode = 1; });\n`);
  fs.writeFileSync(path.join(dir, 'test-good.mjs'), `import test from 'node:test';\ntest('x',()=>{ const b = process.exitCode; process.exitCode = b; });\n`);
  fs.writeFileSync(path.join(dir, 'helper.mjs'), `process.exitCode = 1;\n`);
  const r = scanDir(dir);
  assert.equal(r.checked, 2, '只数两个 test-*.mjs');
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /^test-bad\.mjs:/);
  fs.rmSync(dir, { recursive: true, force: true });
});