import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFailedFiles, recheckFailed, formatRecheck } from './lib/flaky-recheck.mjs';

test('parseFailedFiles：从 TAP 里取文件级 not ok（Windows 双反斜杠要归一）', () => {
  const raw = [
    'ok 1 - 某条用例',
    'not ok 10 - scripts\\\\test-bridge-islands.mjs',
    'not ok 17 - scripts\\\\test-butler-watchlist.mjs',
    'not ok 332 - 真实人格卡可用，且筛选不丢公共内容',
    'not ok 17 - scripts\\\\test-butler-watchlist.mjs',
  ].join('\n');
  const files = parseFailedFiles(raw);
  assert.deepEqual(files, ['scripts/test-bridge-islands.mjs', 'scripts/test-butler-watchlist.mjs']);
});

test('parseFailedFiles：没有文件级失败 → 空数组', () => {
  const raw = 'ok 1 - a\nnot ok 2 - 某断言\n# fail 1\n';
  assert.deepEqual(parseFailedFiles(raw), []);
});

test('recheckFailed：绿/红分别记账，耗时也记', () => {
  let t = 1000;
  const now = () => (t += 100);
  const rows = recheckFailed(['a.mjs', 'b.mjs'], (f) => ({ ok: f === 'a.mjs' }), now);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].file, 'a.mjs');
  assert.equal(rows[0].ok, true);
  assert.equal(rows[1].ok, false);
  assert.equal(rows[0].ms, 100);
});

test('recheckFailed：runOne 抛错按红处理，不炸整轮', () => {
  const rows = recheckFailed(['x.mjs'], () => { throw new Error('spawn 失败'); });
  assert.equal(rows[0].ok, false);
  assert.match(rows[0].note, /spawn 失败/);
});

test('recheckFailed：runOne 返回布尔也能认', () => {
  const rows = recheckFailed(['y.mjs'], () => true);
  assert.equal(rows[0].ok, true);
});

test('formatRecheck：全绿会明说「判定仍然是红」，不许拿来当借口', () => {
  const txt = formatRecheck([{ file: 'a.mjs', ok: true, ms: 10, note: '' }]);
  assert.match(txt, /绿 1 \/ 红 0/);
  assert.match(txt, /判定仍然是红/);
});

test('formatRecheck：空输入返回空串', () => {
  assert.equal(formatRecheck([]), '');
});