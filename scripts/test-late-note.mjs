// 判据：延迟标注 —— 照 dsh-world ecosystem/shared/context.js lateNote
// 消息滞留超过阈值时补一句「这条是 X 前发的，不是刚刚说的」，防把旧「在吗」当成正在进行的对话。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await import('file://' + join(here, '..', 'src', 'late-note.js').replace(/\\/g, '/'));
const { lateNote, LATE_MS } = mod;

let pass = 0;
const ok = (name, fn) => { fn(); console.log('PASS ' + name); pass++; };
const NOW = Date.parse('2026-12-10T15:00:00+08:00');
const at = (minAgo) => new Date(NOW - minAgo * 60_000).toISOString();

ok('L1 阈值是 5 分钟', () => assert.equal(LATE_MS, 5 * 60_000));

ok('L2 刚发的消息不加标注', () => {
  assert.equal(lateNote(at(0), NOW), undefined);
  assert.equal(lateNote(at(4.9), NOW), undefined);
});

ok('L3 超过 5 分钟补延迟句，含相对时间与「不是刚刚说的」', () => {
  const s = lateNote(at(7), NOW);
  assert.ok(s, '应有标注');
  assert.match(s, /7 分钟前/);
  assert.match(s, /不是刚刚说的/);
});

ok('L4 小时级消息按小时表述', () => {
  const s = lateNote(at(125), NOW);
  assert.match(s, /2 小时前|小时/);
});

ok('L5 sentAt 缺失/future/非法 → 不加标注（fail-open）', () => {
  assert.equal(lateNote(undefined, NOW), undefined);
  assert.equal(lateNote(at(-10), NOW), undefined, '未来时间不标');
  assert.equal(lateNote('not-a-date', NOW), undefined);
});

ok('L6 边界：正好 5 分钟标注（>= 阈值）', () => {
  assert.ok(lateNote(at(5), NOW), '等于阈值也应标');
});

ok('L7 默认 now 可取，不传第二参不崩', () => {
  assert.doesNotThrow(() => lateNote(new Date().toISOString()));
});

ok('L8 接入点: bridge.js 已 import 并注册到 bootstrap（能力储备，不侵入主链）', () => {
  const b = readFileSync(join(here, '..', 'src', 'bridge.js'), 'utf8');
  assert.match(b, /from '\.\/late-note\.js'/);
  assert.match(b, /bootstrap\.installAll\(\{[\s\S]{0,400}lateNote:/);
});

console.log(`RESULT ${pass}/8 PASS`);
