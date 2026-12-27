#!/usr/bin/env node
/**
 * 语义去冗余单元测试（2026-12-13，ADR-0057 第二轮）
 *
 * 测的是纯函数 dedupeByVector：判据是"同族最多占 keep 个名额"，第一条永远留下。
 * 不碰网络、不读真库——向量是当场造的归一化假向量。
 *
 * 为什么要单测这一层：它直接决定"每轮注入 5 条里会不会有 4 条在讲同一件事"。
 * 线上账本实测 32.2% 的两两同族对，这种删除必须可预测，否则等于随机少给她几条记忆。
 */
import assert from 'node:assert/strict';
import { dedupeByVector } from '../src/experience/experience-semantic.js';

let pass = 0;
let fail = 0;
const ok = (name) => { pass++; console.log(`  ✓ ${name}`); };
const bad = (name, e) => { fail++; console.log(`  ✗ ${name}\n     ${e?.message ?? e}`); };
const T = (name, fn) => { try { fn(); ok(name); } catch (e) { bad(name, e); } };

// 造一个单位向量：角度决定同族（余弦 = cosθ）
const vec = (deg) => {
  const a = (deg * Math.PI) / 180;
  return [Math.cos(a), Math.sin(a), 0, 0];
};
const item = (id, score) => ({ id, _score: score });
const vecsOf = (list, degs) => Object.fromEntries(list.map((x, i) => [x.id, { v: vec(degs[i]) }]));

// D1 同族压到 keep 条：5 条彼此相差 ≤25°（余弦 ≥0.9），只能留 2
T('D1 同族 5 条只留 keep=2 条', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7), item('d', 6), item('e', 5)];
  const out = dedupeByVector(list, vecsOf(list, [0, 5, 10, 15, 20]), { sim: 0.7, keep: 2 });
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 'a', '分最高的那条必须留下');
});

// D2 互不相干：全留
T('D2 5 条互不同族全留', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7), item('d', 6), item('e', 5)];
  const out = dedupeByVector(list, vecsOf(list, [0, 40, 80, 120, 160]), { sim: 0.7, keep: 2 });
  assert.equal(out.length, 5);
});

// D3 keep 可调
T('D3 keep=3 时同族留 3 条', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7), item('d', 6), item('e', 5)];
  const out = dedupeByVector(list, vecsOf(list, [0, 5, 10, 15, 20]), { sim: 0.7, keep: 3 });
  assert.equal(out.length, 3);
});

// D4 阈值可调：0.99 时 25° 差不算同族（余弦 0.906 < 0.99）
T('D4 sim 提到 0.99 时不再合并', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7), item('d', 6), item('e', 5)];
  const out = dedupeByVector(list, vecsOf(list, [0, 5, 10, 15, 20]), { sim: 0.99, keep: 2 });
  assert.equal(out.length, 5);
});

// D5 没向量的条目照原样放行（不能因为缺向量就丢候选）
T('D5 无向量条目原样保留', () => {
  const list = [item('a', 9), item('novec', 8), item('c', 7)];
  const out = dedupeByVector(list, { a: { v: vec(0) }, c: { v: vec(5) } }, { sim: 0.7, keep: 2 });
  assert.equal(out.length, 3);
  assert.ok(out.some((x) => x.id === 'novec'));
});

// D6 列表本来就 ≤ keep：原样返回（不改小结果集）
T('D6 两条以内不处理', () => {
  const list = [item('a', 9), item('b', 8)];
  const out = dedupeByVector(list, vecsOf(list, [0, 1]), { sim: 0.7, keep: 2 });
  assert.deepEqual(out.map((x) => x.id), ['a', 'b']);
});

// D7 不同长度向量不硬比（维度不一致当没向量）
T('D7 维度不一致视作不可比', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7)];
  const out = dedupeByVector(list, { a: { v: [1, 0] }, b: { v: [1, 0, 0] }, c: { v: [0, 1, 0] } }, { sim: 0.7, keep: 2 });
  assert.equal(out.length, 3);
});

// D8 真实形状：最大族 2 条 + 另一族 2 条 + 1 条独立 → 5 条全留（keep=2 正好不触发）
T('D8 两族各 2 条时都保留', () => {
  const list = [item('a', 9), item('b', 8), item('c', 7), item('d', 6), item('e', 5)];
  const out = dedupeByVector(list, vecsOf(list, [0, 0, 90, 90, 170]), { sim: 0.7, keep: 2 });
  assert.equal(out.length, 5);
});

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
