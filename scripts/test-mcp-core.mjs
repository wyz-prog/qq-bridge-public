// mcp-snowluma-core 的直测（2026-12-15，拆出来的基础设施层）。
// R3 要求新模块必须有测试锚点；这里测的是真正有分支的纯函数，
// 不碰 onebot / agentApi 这类要真连桥接的东西（那部分由 test-mcp-safe 覆盖）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isAllowed,
  errorText,
  messagesSchema,
  netErrCode,
  bodyReplayable,
  unquoteJsonString,
  RETRY_NEVER_SENT,
  RETRY_MAYBE_SENT,
  RETRY_DELAYS,
} from '../src/mcp/mcp-snowluma-core.mjs';

test('isAllowed：deny 优先、allow 非空按白名单、allow 空时看 allowAllWhenEmpty', () => {
  assert.equal(isAllowed(['1', '2'], ['2'], '2', true), false, 'deny 命中直接拒');
  assert.equal(isAllowed(['1'], [], '2', true), false, 'allow 非空时不在名单就拒');
  assert.equal(isAllowed(['1'], [], '1', false), true, 'allow 非空时在名单就放');
  assert.equal(isAllowed([], [], '9', true), true, 'allow 空 + allowAllWhenEmpty 放行');
  assert.equal(isAllowed([], [], '9', false), false, 'allow 空 + 不放行全量');
  assert.equal(isAllowed(['1'], [], 1, false), true, '数字 id 也按字符串比');
});

test('unquoteJsonString：JSON 字符串解包，其余原样（复用 text-guards）', () => {
  assert.equal(unquoteJsonString('"你好"'), '你好');
  assert.equal(unquoteJsonString('  "你好"  '), '你好', '前后空格先去再判断');
  assert.equal(unquoteJsonString('你好'), '你好');
  assert.equal(unquoteJsonString('"未闭合'), '"未闭合', '解析失败就原样返回');
  assert.equal(unquoteJsonString(42), 42, '非字符串原样');
});

test('errorText：字符串/对象/数字都能给出可读文本，实在取不到才用 fallback', () => {
  assert.equal(errorText('  桥接忙  ', 'fb'), '桥接忙');
  assert.equal(errorText({ code: 500, message: 'boom' }, 'fb'), '{"code":500,"message":"boom"}');
  assert.equal(errorText({ error: 'ok:false' }, 'fb'), '{"error":"ok:false"}', '能 stringify 就整段给 JSON');
  assert.equal(errorText({}, 'fb'), 'fb', '空对象取不到任何字段才用 fallback');
  assert.equal(errorText(0, 'fb'), '0', '数字 0 是有效值，不能落 fallback');
  assert.equal(errorText(null, 'fb'), 'fb');
});

test('messagesSchema：字符串归一成数组，对外只暴露 array（不能有 anyOf）', () => {
  const s = messagesSchema();
  assert.deepEqual(s.parse('你好'), ['你好']);
  assert.deepEqual(s.parse('["a","b"]'), ['a', 'b'], 'JSON 数组串也拆开');
  assert.deepEqual(s.parse(['a']), ['a']);
  assert.throws(() => s.parse([]), '空数组要被拒');
  assert.throws(() => s.parse('[]'), '空 JSON 数组要被拒');
});

test('netErrCode：从 cause 链里挖最内层错误码', () => {
  assert.equal(netErrCode({ code: 'ECONNREFUSED' }), 'ECONNREFUSED');
  assert.equal(netErrCode({ code: 'econnreset' }), 'ECONNRESET', '统一大写');
  assert.equal(netErrCode({ message: 'fetch failed', cause: { cause: { code: 'UND_ERR_SOCKET' } } }), 'UND_ERR_SOCKET');
  assert.equal(netErrCode({}), '');
  assert.equal(netErrCode(null), '');
});

test('bodyReplayable：只有字符串/Buffer/Uint8Array 能重放，流不行', () => {
  assert.equal(bodyReplayable(undefined), true);
  assert.equal(bodyReplayable('x'), true);
  assert.equal(bodyReplayable(Buffer.from('x')), true);
  assert.equal(bodyReplayable(new Uint8Array([1])), true);
  assert.equal(bodyReplayable({ stream: true }), false, '流式 body 重放会变成空请求');
});

test('重试口径：A 类任何方法可重试、B 类只对幂等方法，延迟四档', () => {
  assert.ok(RETRY_NEVER_SENT.has('ECONNREFUSED'));
  assert.ok(!RETRY_NEVER_SENT.has('ECONNRESET'), 'ECONNRESET 属于 B 类（可能已处理）');
  assert.ok(RETRY_MAYBE_SENT.has('ECONNRESET'));
  assert.deepEqual(RETRY_DELAYS, [500, 1500, 3000, 3500]);
});