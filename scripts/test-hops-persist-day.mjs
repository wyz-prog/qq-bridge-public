// 判据：hops 状态落盘必须保留 day，否则每次读都当「无 day = 新的一天」归零，
// 导致 hops 永远是 1、连歇永远归零，防躺平/熔断语义全失效。
// CLI 是脚本，用源码形状断言 writeHops 写出时 day 不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { rolloverHops } from '../src/autonomous/autonomous-scheduler-lib.js';

const cli = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'autonomous-scheduler.mjs'), 'utf8');

test('P① 真实 hops 文件落盘带 day 字段', (t) => {
  const p = path.join(import.meta.dirname, '..', 'state', 'scheduler-hops.json');
  // 2026-12-23 修（CI 在 Linux 干净检出上红）：这是「本机真实状态文件」的形状检查，
  // 干净检出里 state/ 根本不存在，以前直接 readFileSync 就 ENOENT 把整批判红。
  // 有文件才验形状，没有就跳过并说明原因（跳过 ≠ 通过：CI 日志里能看见这行）。
  if (!fs.existsSync(p)) {
    t.skip('本机没有 state/scheduler-hops.json（干净检出），P② 的源码形状判据仍生效');
    return;
  }
  const st = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(typeof st.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(st.day), `hops 落盘应有 day，实际 ${JSON.stringify(st)}`);
});

test('P② writeHops 函数体强制补 day（任何调用点都丢不了）', () => {
  // 防御点在 writeHops 内部：v.day ?? 当前日期 → {...v, day} 落盘
  const m = cli.match(/function writeHops\(v\)\s*\{([\s\S]{0,400}?)\n\}/);
  assert.ok(m, '找到 writeHops 函数体');
  assert.match(m[1], /day\s*=/, '函数体内计算 day');
  assert.match(m[1], /\.day\s*\?\?/, '缺省时回退当前日期');
  assert.match(m[1], /\{\s*\.\.\.v\s*,\s*day\s*\}/, '落盘对象带 day');
});

test('P③ 模拟：同日两次 rolloverHops 后 hops 连续累加（不归零）', () => {
  const at1 = Date.parse('2026-12-06T09:00:00Z');
  const at2 = Date.parse('2026-12-06T10:00:00Z');
  const s1 = rolloverHops({ hops: 3, idleRounds: 0, restStreak: 1, day: '2026-12-06' }, at1);
  const s2 = rolloverHops({ ...s1, hops: 4 }, at2); // 假设 writeHops 保留了 day
  assert.equal(s2.hops, 4, '同日读回不应归零');
  assert.equal(s2.restStreak, 1, '连歇数不应被清');
});
