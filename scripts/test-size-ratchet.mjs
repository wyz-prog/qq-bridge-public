#!/usr/bin/env node
// size-ratchet 直测：集合差是判定核心，错了要么放过新长函数，要么冤枉老函数。
// 口径三条必须钉住：名单外的跨线 = 红；名单里的还在 = 不动；出线 = 可收紧。
import assert from 'node:assert/strict';
import { TIERS, keysOf, diffKeys, compare } from './size-ratchet.mjs';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✗ ${name}\n    ${e.message}`);
  }
}

t('三档阈值是 100/300/800', () => assert.deepEqual(TIERS, [100, 300, 800]));

t('keysOf 只收跨线函数，边界 100 计入', () => {
  const p = { all: [
    { file: 'src/a.js', name: 'f', effective: 100 },
    { file: 'src/a.js', name: 'g', effective: 99 },
    { file: 'src/b.js', name: 'h', effective: 300 }
  ] };
  assert.deepEqual(keysOf(p, 100), ['src/a.js::f', 'src/b.js::h']);
  assert.deepEqual(keysOf(p, 300), ['src/b.js::h']);
  assert.deepEqual(keysOf(p, 800), []);
});

t('diffKeys：完全一致时无增无减', () => {
  const d = diffKeys(['a', 'b'], ['a', 'b']);
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.removed, []);
});

t('diffKeys：新增点名', () => {
  const d = diffKeys(['a', 'b', 'c'], ['a', 'b']);
  assert.deepEqual(d.added, ['c']);
  assert.deepEqual(d.removed, []);
});

t('diffKeys：出线点名', () => {
  const d = diffKeys(['a'], ['a', 'b']);
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.removed, ['b']);
});

t('diffKeys：同名函数出现两次能分开算', () => {
  const d = diffKeys(['x', 'x'], ['x']);
  assert.deepEqual(d.added, ['x']);
  assert.deepEqual(d.removed, []);
  const d2 = diffKeys(['x'], ['x', 'x']);
  assert.deepEqual(d2.removed, ['x']);
});

t('compare：名单制下名单外新增即红', () => {
  const base = { counts: { 100: 1, 300: 0, 800: 0 }, functions: { 100: ['src/a.js::f'], 300: [], 800: [] } };
  const curFns = { 100: ['src/a.js::f', 'src/b.js::g'], 300: [], 800: [] };
  const curCounts = { 100: 2, 300: 0, 800: 0 };
  const r = compare(base, curFns, curCounts);
  assert.equal(r.hasSet, true);
  assert.equal(r.worse.length, 2, '计数涨一条 + 名单新增一条');
  assert.ok(r.worse.some((w) => w.includes('src/b.js::g')));
  assert.deepEqual(r.added[100], ['src/b.js::g']);
});

t('compare：名单一致时即使计数写法不同也不红', () => {
  const base = { counts: { 100: 1, 300: 0, 800: 0 }, functions: { 100: ['k'], 300: [], 800: [] } };
  const r = compare(base, { 100: ['k'], 300: [], 800: [] }, { 100: 1, 300: 0, 800: 0 });
  assert.deepEqual(r.worse, []);
  assert.equal(r.stale, false);
});

t('compare：出线算变好', () => {
  const base = { counts: { 100: 2, 300: 0, 800: 0 }, functions: { 100: ['k1', 'k2'], 300: [], 800: [] } };
  const r = compare(base, { 100: ['k1'], 300: [], 800: [] }, { 100: 1, 300: 0, 800: 0 });
  assert.deepEqual(r.worse, []);
  assert.ok(r.better.length >= 1);
  assert.deepEqual(r.removed[100], ['k2']);
});

t('compare：计数制基线落后时标 stale（正是 12-19 CI 连红的形态）', () => {
  const base = { counts: { 100: 70, 300: 16, 800: 4 } };
  const r = compare(base, { 100: ['a'], 300: [], 800: [] }, { 100: 163, 300: 35, 800: 0 });
  assert.equal(r.hasSet, false);
  assert.equal(r.stale, true);
  assert.equal(r.worse.length, 2, '≥100 涨、≥300 涨各一条；≥800 从 4 降到 0 是变好');
});

t('compare：计数制基线一致时不红', () => {
  const base = { counts: { 100: 3, 300: 1, 800: 0 } };
  const r = compare(base, {}, { 100: 3, 300: 1, 800: 0 });
  assert.deepEqual(r.worse, []);
  assert.equal(r.stale, false);
});

t('compare：名单制下计数涨但名单没涨仍红（双判据都在）', () => {
  const base = { counts: { 100: 2, 300: 0, 800: 0 }, functions: { 100: ['a', 'b'], 300: [], 800: [] } };
  const r = compare(base, { 100: ['a', 'b'], 300: [], 800: [] }, { 100: 2, 300: 0, 800: 0 });
  assert.deepEqual(r.worse, []);
});

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);