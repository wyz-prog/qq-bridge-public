// 借鉴社区薄治理层「写路径 content_hash 精确指纹」判据（2026-12-05）。
// 社区做法：归一化 → content_hash → hash 命中即 NOOP；解决 ADD-only 把同一事实换说法攒成多条。
// 本项目的边界（经历流水 ≠ 事实库）：
//   - 学「全文哈希指纹」：去重键从 text.slice(0,40) 换成全文 hash，修「前 40 字相同、后面不同被误合并」。
//   - 不学「全局 NOOP」：保留 5 分钟时间窗，她真的在不同时间说过两次同样的话，就得留两条经历。
//   - 指纹不泄露正文明文（不能把原话拼进去）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dedupKey, contentHash } from './shared-journal.mjs';

const E = (over = {}) => ({ source: 'qq', scope: 'private', who: 'self', text: '', ts: 1764931200000, ...over });
const T = 1764931200000; // 落在同一个 5 分钟窗内

test('C1 前40字相同、后面不同 → 两条不误合并（修 slice(0,40) 的漏）', () => {
  const a = E({ text: 'X'.repeat(40) + '啊' });
  const b = E({ text: 'X'.repeat(40) + '哦' });
  // 前 40 字完全一致，第 41 字起不同（正是 slice(0,40) 会误合并的场景）
  assert.equal(a.text.slice(0, 40), b.text.slice(0, 40));
  assert.notEqual(dedupKey(a), dedupKey(b), '前40字相同但全文不同，必须算两条');
});

test('C2 完全相同 + 同一时间窗 → 合并（保持幂等）', () => {
  const a = E({ text: '我刚在看别的' });
  const b = E({ text: '我刚在看别的', ts: T + 1000 });
  assert.equal(dedupKey(a), dedupKey(b));
});

test('C3 完全相同 + 不同时间窗 → 两条（保留真实重复经历）', () => {
  const a = E({ text: '好饿' });
  const b = E({ text: '好饿', ts: T + 5 * 60 * 1000 + 1000 });
  assert.notEqual(dedupKey(a), dedupKey(b), '不同时间说同样的话，是两次真实经历，不抹掉');
});

test('C4 contentHash 稳定：同一正文多次哈希一致', () => {
  const t = '12-05 20:41 在游乐场写了一张便签';
  assert.equal(contentHash(t), contentHash(t));
  assert.equal(contentHash(t), contentHash(t + ''));
});

test('C5 指纹是定长 hex，且不泄露正文明文', () => {
  const secret = '老大说的那句不能外传的原话XYZ';
  const h = contentHash(secret);
  assert.match(h, /^[0-9a-f]{12,64}$/);
  assert.ok(!h.includes(secret));
  assert.ok(!h.includes('原话'));
});

test('C6 source / scope / who 不同不合并（保持窗口隔离）', () => {
  const base = E({ text: '同一句话' });
  assert.notEqual(dedupKey(base), dedupKey(E({ text: '同一句话', source: 'home' })));
  assert.notEqual(dedupKey(base), dedupKey(E({ text: '同一句话', scope: 'group' })));
  assert.notEqual(dedupKey(base), dedupKey(E({ text: '同一句话', who: '老大' })));
});

test('C7 空正文 / 缺字段不崩，降级为稳定值', () => {
  assert.doesNotThrow(() => dedupKey(E({ text: '' })));
  assert.doesNotThrow(() => dedupKey({}));
  assert.equal(contentHash(''), contentHash(''));
});

test('C8 全文任意位置变更都改变指纹（不只是前40字）', () => {
  const a = contentHash('A'.repeat(50) + '真');
  const b = contentHash('A'.repeat(50) + '假');
  assert.notEqual(a, b);
});
