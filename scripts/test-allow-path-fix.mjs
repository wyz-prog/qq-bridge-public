import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBasenameIndex, planAllowFixes, rewriteModules } from './lib/allow-path-fix.mjs';

test('buildBasenameIndex：按文件名分组，同名进同一桶', () => {
  const idx = buildBasenameIndex(['src/a/x.js', 'src/b/x.js', 'src/c/y.js']);
  assert.deepEqual(idx.get('x.js'), ['src/a/x.js', 'src/b/x.js']);
  assert.deepEqual(idx.get('y.js'), ['src/c/y.js']);
});

test('planAllowFixes：文件还在 → 不算要修', () => {
  const r = planAllowFixes([{ module: 'src/a.js' }], { index: new Map(), exists: () => true });
  assert.deepEqual(r.ok, ['src/a.js']);
  assert.equal(r.fixes.length, 0);
});

test('planAllowFixes：唯一同名命中 → 给出 from/to', () => {
  const index = buildBasenameIndex(['src/console-routes/console-routes-library.js']);
  const r = planAllowFixes([{ module: 'src/console-routes-library.js' }], { index, exists: () => false });
  assert.deepEqual(r.fixes, [{ from: 'src/console-routes-library.js', to: 'src/console-routes/console-routes-library.js' }]);
});

test('planAllowFixes：多处同名 → 歧义，不猜', () => {
  const index = buildBasenameIndex(['src/a/x.js', 'src/b/x.js']);
  const r = planAllowFixes([{ module: 'src/x.js' }], { index, exists: () => false });
  assert.equal(r.fixes.length, 0);
  assert.equal(r.ambiguous.length, 1);
  assert.equal(r.ambiguous[0].cands.length, 2);
});

test('planAllowFixes：src 下完全没有同名 → missing', () => {
  const r = planAllowFixes([{ module: 'src/gone.js' }], { index: new Map(), exists: () => false });
  assert.equal(r.missing.length, 1);
  assert.equal(r.fixes.length, 0);
});

test('rewriteModules：同一 module 的多条一起改，其它字段与格式纹丝不动', () => {
  const text = [
    '{',
    '  "entries": [',
    '    { "module": "src/old.js", "line": 1 },',
    '    { "module": "src/old.js", "line": 9 },',
    '    { "module": "src/keep.js", "line": 3 }',
    '  ]',
    '}',
  ].join('\n');
  const out = rewriteModules(text, [{ from: 'src/old.js', to: 'src/new/old.js' }]);
  assert.equal((out.match(/"src\/new\/old\.js"/g) || []).length, 2);
  assert.equal((out.match(/"src\/old\.js"/g) || []).length, 0);
  assert.match(out, /"src\/keep\.js"/);
  assert.equal(out.split('\n').length, text.split('\n').length);
});