// mcp-snowluma-tools-douyin 的直测（2026-12-15 第三刀搬出的抖音工具组）。
// 这块不发网络请求、不启子进程也能验的部分是「注册面」：
// 工具名、描述里的使用时机、参数 schema 的边界。真正的子进程调用靠人工跑工具验证。
//
// 注意：MCP SDK 的 server.tool(name, desc, shape, handler) 第三参是**字段表**（plain object，
// 值是 zod 字段），不是 z.object(...)，所以边界校验要在单个字段上调 parse。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerDouyinTools } from '../src/mcp/mcp-snowluma-tools-douyin.mjs';

function harness() {
  const tools = [];
  registerDouyinTools({ tool: (...args) => tools.push(args) });
  return tools;
}

test('只注册一个工具，名字是 qq_douyin_look', () => {
  const tools = harness();
  assert.equal(tools.length, 1);
  assert.equal(tools[0][0], 'qq_douyin_look');
});

test('描述里保留使用时机与代价说明（模型靠它决定要不要翻页/截图）', () => {
  const desc = harness()[0][1];
  assert.match(desc, /我在刷抖音/);
  assert.match(desc, /scroll>0 会向下翻页/);
  assert.match(desc, /shot=true/);
});

test('参数字段表正好 limit / scroll / shot 三个键', () => {
  const shape = harness()[0][2];
  assert.deepEqual(Object.keys(shape).sort(), ['limit', 'scroll', 'shot']);
});

test('limit 边界 1..50，越界被拒、省略时交给 handler 默认值', () => {
  const { limit } = harness()[0][2];
  assert.equal(limit.parse(1), 1);
  assert.equal(limit.parse(50), 50);
  assert.throws(() => limit.parse(0));
  assert.throws(() => limit.parse(51));
  assert.equal(limit.parse(undefined), undefined, 'optional 字段省略时为 undefined');
});

test('scroll 下限是 0（不翻页），负数被拒', () => {
  const { scroll } = harness()[0][2];
  assert.equal(scroll.parse(0), 0);
  assert.throws(() => scroll.parse(-1));
});

test('handler 是函数（入参、上下文两个槽）', () => {
  assert.equal(typeof harness()[0][3], 'function');
});