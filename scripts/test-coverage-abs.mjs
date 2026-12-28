// test-coverage-abs — 覆盖率判定改成「绝对行数优先」之后的判据回归。
//
// 为什么单开一份：2026-12-20 的 CI 连红在 bridge-stage-10.js（行 78.07→76.91、函数 35→30），
// 追下去不是测试被删，是基线过期 + 文件变长（搬家改路径、加沙箱守卫、加注释块）导致分母变大。
// 百分比口径对这类变化天然敏感 —— 覆盖行数一行没少，百分比也跌。改成先比 lcov 的 LH/LF，
// 这几条判定要是写错了，要么把真退步放过（红线失守），要么把没退步的判成退步（又逼人写怪代码）。
import assert from 'node:assert/strict';
import test from 'node:test';

const { parseLcov, judgeLine, judgeFuncs } = await import('../scripts/lib/coverage-judge.mjs');

test('parseLcov：两段记录、字段齐全、缺 LF 的记录被丢掉', () => {
  const text = [
    'TN:',
    'SF:/repo/src/a.js',
    'FN:1,f',
    'FNF:2',
    'FNH:1',
    'BRF:3',
    'BRH:2',
    'LH:11',
    'LF:14',
    'end_of_record',
    'SF:src/b.js',
    'LH:5',
    'end_of_record',
    'SF:src/c.js',
    'LF:9',
    'LH:9',
    'FNF:1',
    'FNH:1',
    'BRF:2',
    'BRH:2',
    'end_of_record'
  ].join('\n');
  const r = parseLcov(text);
  assert.deepEqual(Object.keys(r).sort(), ['a.js', 'c.js'], '没有 LF 的 b.js 不该进表');
  assert.equal(r['a.js'].lh, 11);
  assert.equal(r['a.js'].lf, 14);
  assert.equal(r['a.js'].fnh, 1);
  assert.equal(r['a.js'].fnf, 2);
  assert.equal(r['c.js'].lh, 9);
});

test('parseLcov：空文本与乱文本不抛', () => {
  assert.deepEqual(parseLcov(''), {});
  assert.deepEqual(parseLcov('随便一段\nLF:3\n'), {}, '没有 SF 的行不该被算进任何文件');
  assert.deepEqual(parseLcov(null), {});
});

test('judgeLine：文件变长、命中行数不变 → 不算跌（这正是 stage-10 的形状）', () => {
  // 基线 566/725，现在 566/735：百分比从 78.07 掉到 77.01，但覆盖一行没少
  const r = judgeLine({ floor: { line: 78.07, lf: 725, lh: 566 }, cur: { line: 77.01, lf: 735, lh: 566 } });
  assert.equal(r.verdict, 'same');
  assert.equal(r.metric, 'abs');
});

test('judgeLine：命中行数真少了 3 行 → 判跌，报绝对量', () => {
  const r = judgeLine({ floor: { line: 78.07, lf: 725, lh: 566 }, cur: { line: 76.91, lf: 733, lh: 563 } });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.metric, 'abs');
  assert.match(r.text, /566→563/);
  assert.match(r.text, /少 3 行/);
});

test('judgeLine：文件变短（删代码/搬家）→ 判「未覆盖行数」，不再退回百分比', () => {
  // 2026-12-28：旧口径是退回百分比，结果搬走已覆盖代码必然被判红（dsh-client.js 799→735 现场）。
  // 现在改判未覆盖行数：400→240 那组（未覆盖 100→60）是不判红的，只是信息行。
  const r = judgeLine({ floor: { line: 80, lf: 500, lh: 400 }, cur: { line: 80, lf: 300, lh: 240 } });
  assert.equal(r.verdict, 'near');
  assert.equal(r.metric, 'shrink');
  const r2 = judgeLine({ floor: { line: 80, lf: 500, lh: 400 }, cur: { line: 75, lf: 300, lh: 225 } });
  assert.equal(r2.verdict, 'near');
  assert.equal(r2.metric, 'shrink');
  assert.match(r2.text, /缩到/);
});

test('judgeLine：老基线没有绝对量 → 退回百分比（兼容 12-18 基线）', () => {
  const r = judgeLine({ floor: { line: 78.07 }, cur: { line: 76.91, lf: 733, lh: 563 } });
  assert.equal(r.metric, 'pct');
  assert.equal(r.verdict, 'fail');
  const r2 = judgeLine({ floor: { line: 70 }, cur: { line: 71, lf: 733, lh: 520 } });
  assert.equal(r2.verdict, 'win');
});

test('judgeLine：白盒批容差只在百分比口径生效，绝对量按 0 容差', () => {
  const pct = judgeLine({ floor: { line: 78 }, cur: { line: 76.9 }, shaky: true, tol: 2 });
  assert.equal(pct.verdict, 'near');
  const abs = judgeLine({ floor: { line: 78, lf: 100, lh: 80 }, cur: { line: 76.9, lf: 100, lh: 79 }, shaky: true, tol: 2 });
  assert.equal(abs.verdict, 'fail');
});

test('judgeFuncs：被调函数少一个 → 判跌（绝对量）', () => {
  const r = judgeFuncs({ floor: { funcs: 35, fnf: 20, fnh: 7 }, cur: { funcs: 30, fnf: 20, fnh: 6 } });
  assert.equal(r.verdict, 'fail');
  assert.match(r.text, /7→6/);
});

test('judgeFuncs：老基线无绝对量 → 百分比判，跌了就红', () => {
  const r = judgeFuncs({ floor: { funcs: 35 }, cur: { funcs: 30, fnf: 20, fnh: 6 } });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.metric, 'pct');
  const ok = judgeFuncs({ floor: { funcs: 30 }, cur: { funcs: 30 } });
  assert.equal(ok.verdict, 'same');
});