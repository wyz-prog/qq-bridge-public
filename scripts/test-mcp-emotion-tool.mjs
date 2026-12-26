// mcp-snowluma-tools-emotion 的直测（2026-12-15 第四刀搬出的情绪只读工具）。
// 真实查询要连 emotion.db，这里验的是注册面：工具名、参数枚举、描述里的使用时机。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerEmotionTool } from '../src/mcp/mcp-snowluma-tools-emotion.mjs';

function harness() {
  const tools = [];
  registerEmotionTool({ tool: (...args) => tools.push(args) });
  return tools;
}

test('只注册一个工具，名字是 qq_emotion', () => {
  const tools = harness();
  assert.equal(tools.length, 1);
  assert.equal(tools[0][0], 'qq_emotion');
});

test('描述里保留「先查 mood 再查 feeling」的用法（模型靠它决定查哪本账）', () => {
  const desc = harness()[0][1];
  assert.match(desc, /action="mood"/);
  assert.match(desc, /先查 mood，再查 feeling/);
});

test('action 只接受 5 个已知值', () => {
  const { action } = harness()[0][2];
  for (const ok of ['events', 'people', 'feeling', 'mood', 'count']) assert.equal(action.parse(ok), ok);
  assert.throws(() => action.parse('nope'));
});

test('事件类型是固定枚举（新增类型必须同时改这里，防止拼错静默返回空）', () => {
  const { type } = harness()[0][2];
  assert.equal(type.parse('praise'), 'praise');
  assert.throws(() => type.parse('praize'));
});

test('limit / since_hours 可选，省略时为 undefined', () => {
  const shape = harness()[0][2];
  assert.equal(shape.limit.parse(undefined), undefined);
  assert.equal(shape.since_hours.parse(undefined), undefined);
  assert.throws(() => shape.limit.parse('50'), 'z.number() 不做字符串转换，上游传字符串 50 会被 schema 拦');
});