// mcp-snowluma-tools-memory 的直测（2026-12-15 第五刀搬出的 v2 会话/记忆工具族）。
// 这 11 个工具是同构的「收 {key,token,...} → 调 agentApi → serializeModelData」，
// 在这里能验的是注册面（数量、名字、顺序、关键参数），真实调用由 test-mcp-safe 与线上探针覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerMemoryTools } from '../src/mcp/mcp-snowluma-tools-memory.mjs';

function harness() {
  const tools = [];
  registerMemoryTools({ tool: (...args) => tools.push(args) });
  return tools;
}

// zod v4：optional/default 是包一层的 `_def.innerType`，要剥掉才能拿到对象字段表
function objShape(sch) {
  let s = sch;
  for (let i = 0; i < 5 && (s?._def?.type === 'optional' || s?._def?.type === 'default'); i++) s = s._def.innerType;
  return s?._def?.shape ?? {};
}

const EXPECT = [
  'qq_report_feedback',
  'qq_get_my_recent_messages',
  'qq_get_message_detail',
  'qq_get_active_members',
  'qq_memory_append',
  'qq_memory_query',
  'qq_memory_remove',
  'qq_memory_clear',
  'qq_notify_window',
  'qq_slang_query',
  'qq_slang_submit',
];

test('注册 11 个工具，名字与顺序都不变（顺序会影响 tools/list 的稳定输出）', () => {
  const names = harness().map((t) => t[0]);
  assert.deepEqual(names, EXPECT);
});

test('每个工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 6, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('qq_memory_append 的 category 只收 4 类，extra.importance 有 0.6~1.8 的夹取', () => {
  const [, , shape] = harness().find((t) => t[0] === 'qq_memory_append');
  assert.deepEqual(Object.keys(shape).sort(), ['category', 'content', 'extra', 'key', 'token']);
  for (const ok of ['activeTopic', 'pendingThought', 'memberImpression', 'profile']) assert.equal(shape.category.parse(ok), ok);
  assert.throws(() => shape.category.parse('unknown'));
  const imp = objShape(shape.extra).importance;   // extra 是 optional(object)，要先剥 optional
  assert.equal(imp.parse(1.8), 1.8);
  assert.throws(() => imp.parse(1.9));
  assert.throws(() => imp.parse(0.5));
});

test('qq_get_message_detail 用 coerce.string 收 messageId（QQ 消息 id 可能是负数，也可能被上游传成数字）', () => {
  const [, , shape] = harness().find((t) => t[0] === 'qq_get_message_detail');
  assert.equal(shape.messageId.parse(-123), '-123');
  assert.equal(shape.messageId.parse(456), '456');
});

test('qq_get_active_members 的 limit 是普通数字（上限靠描述约定，schema 不夹）', () => {
  const [, , shape] = harness().find((t) => t[0] === 'qq_get_active_members');
  assert.equal(shape.limit.parse(20), 20);
  assert.equal(shape.limit.parse(undefined), undefined);
});