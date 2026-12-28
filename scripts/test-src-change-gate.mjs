// test-src-change-gate — 第 ㉕ 道闸（src-change-needs-test）的判定回归。
// 只测纯函数 judge()：真跑暂存区那部分在临时仓库里验过，不进这里（避免测试依赖 git 状态）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { judge } from './src-change-needs-test.mjs';

const floors = new Set(['a.js', 'b.js']);
const base = { floors, hasTestChange: false };

test('被盯着的 src 有逻辑改动、无测试无理由 → 拦', () => {
  const r = judge({ ...base, files: ['src/a.js'], logicalByFile: { 'src/a.js': 3 } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.hit, ['src/a.js']);
});

test('同单带测试 → 放行', () => {
  const r = judge({ ...base, files: ['src/a.js'], logicalByFile: { 'src/a.js': 3 }, hasTestChange: true });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'test');
});

test('带足字理由 → 放行', () => {
  const r = judge({ ...base, files: ['src/a.js'], logicalByFile: { 'src/a.js': 3 }, reason: '搬家切片只改 import 路径' });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'reason');
});

test('理由太短 → 仍拦', () => {
  const r = judge({ ...base, files: ['src/a.js'], logicalByFile: { 'src/a.js': 3 }, reason: '搬家' });
  assert.equal(r.ok, false);
});

test('不在 floors 的新 src 文件 → 放行，交给第 ⑳ 道', () => {
  const r = judge({ ...base, files: ['src/brand-new.js'], logicalByFile: { 'src/brand-new.js': 9 } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.hit, []);
});

test('纯注释/空白改动（逻辑行 0）→ 放行', () => {
  const r = judge({ ...base, files: ['src/a.js'], logicalByFile: { 'src/a.js': 0 } });
  assert.equal(r.ok, true);
});

test('豁免表登记过 → 放行', () => {
  const r = judge({ ...base, files: ['src/b.js'], logicalByFile: { 'src/b.js': 2 }, allow: { 'src/b.js': '纯转发导出' } });
  assert.equal(r.ok, true);
});

test('非 src 路径（scripts 下的测试）不算数', () => {
  const r = judge({ ...base, files: ['scripts/test-x.mjs'], logicalByFile: { 'scripts/test-x.mjs': 5 } });
  assert.equal(r.ok, true);
});