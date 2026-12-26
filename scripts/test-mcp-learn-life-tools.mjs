// mcp-snowluma-tools-learn-life 的直测（2026-12-15 第七刀搬出的学习 / 学习缺口 / 人生线日记 15 个工具）。
// 注册面 + 几个有约束的参数（枚举、范围），真实调用由 test-mcp-safe 与线上探针覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerLearnLifeTools } from '../src/mcp/mcp-snowluma-tools-learn-life.mjs';

function harness() {
  const tools = [];
  registerLearnLifeTools({ tool: (...args) => tools.push(args) });
  return tools;
}

const EXPECT = [
  'qq_learn_recall',
  'qq_learn_forget',
  'qq_learn_revise',
  'qq_learn_quiet',
  'qq_learn_capacity',
  'qq_study',
  'qq_study_recall',
  'qq_study_forget',
  'qq_study_gaps',
  'qq_life_recall',
  'qq_diary_read',
  'qq_day_timeline',
  'qq_diary_append',
  'qq_life_chapters',
  'qq_life_write',
];

test('注册 15 个工具，名字与顺序都不变', () => {
  assert.deepEqual(harness().map((t) => t[0]), EXPECT);
});

test('每个工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 10, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('会话类工具都要 key + token（没有它后端无法定位会话）', () => {
  const need = ['qq_study', 'qq_study_recall', 'qq_life_recall', 'qq_diary_append', 'qq_life_write', 'qq_day_timeline'];
  for (const name of need) {
    const shape = harness().find((t) => t[0] === name)[2];
    assert.ok('key' in shape, `${name} 缺 key`);
    assert.ok('token' in shape, `${name} 缺 token`);
  }
});

test('qq_life_write 的 kind 只收人生线约定的事件类型', () => {
  const shape = harness().find((t) => t[0] === 'qq_life_write')[2];
  const allowed = shape.kind._def?.values ?? shape.kind.options ?? [];
  assert.ok(allowed.length >= 3, 'kind 应该是枚举');
  assert.equal(shape.kind.parse(allowed[0]), allowed[0]);
});

test('qq_diary_read 的 limit 上限 10 条（schema 真夹，不是靠描述约定）', () => {
  const diary = harness().find((t) => t[0] === 'qq_diary_read')[2];
  assert.equal(diary.limit.parse(10), 10);
  assert.throws(() => diary.limit.parse(11), /Too big/);
  assert.throws(() => diary.limit.parse('abc'));
});