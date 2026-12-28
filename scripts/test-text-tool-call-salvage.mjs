// 文本里的工具调用抢救：认出 <tool_call> 形态、只放行发送类、把谁/发什么捞出来（2026-12-20）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTextToolCalls, extractTextSend, isOnlyTextToolCalls, looksLikeTextToolCall } from '../src/text/text-tool-call-salvage.js';

// 2026-12-20：looksLikeTextToolCall 从内部判断提成导出（mux 侧要统一问同一个判据，
// 免得「该不该打捞」在两处各写一份正则）。提成导出就必须有测试跟着，否则新增导出闸会拦，
// 而它拦得有道理——没人提到的东西，改了也没人知道坏没坏。
test('looksLikeTextToolCall 只认工具调用外壳，不误伤普通聊天', () => {
  assert.equal(looksLikeTextToolCall(SAMPLE), true, '带 <tool_call> 外壳的必须认出来');
  assert.equal(looksLikeTextToolCall('还卡着，念出来那股班味没散'), false, '普通一句话不能被当成工具调用');
  assert.equal(looksLikeTextToolCall(''), false, '空串不认');
  assert.equal(looksLikeTextToolCall('<invoke name="qq_say">'), true, '另一种外壳（invoke）也算');
});


const SAMPLE = '<tool_call>mcp__snowluma__qq_send_message<arg_key>key</arg_key><arg_value>private:<qq-id></arg_value><arg_key>messages</arg_key><arg_value>["还卡着，念出来那股班味没散"]</arg_value></tool_call>';

test('parseTextToolCalls 拆出工具名与 key/messages 参数', () => {
  const calls = parseTextToolCalls(SAMPLE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'mcp__snowluma__qq_send_message');
  assert.equal(calls[0].args.key, 'private:<qq-id>');
  assert.equal(calls[0].args.messages, '["还卡着，念出来那股班味没散"]');
});

test('extractTextSend 放行发送类：归一 key、解出 messages 列表', () => {
  const out = extractTextSend(SAMPLE);
  assert.ok(out);
  assert.equal(out.key, 'private:<qq-id>');
  assert.deepEqual(out.messages, ['还卡着，念出来那股班味没散']);
  assert.equal(out.tool, 'mcp__snowluma__qq_send_message');
});

test('只给 QQ 号时按私聊归一 key', () => {
  const t = '<tool_call>qq_send<arg_key>user_id</arg_key><arg_value><qq-id></arg_value><arg_key>messages</arg_key><arg_value>["在吗"]</arg_value></tool_call>';
  const out = extractTextSend(t);
  assert.equal(out.key, 'private:<qq-id>');
  assert.deepEqual(out.messages, ['在吗']);
});

test('非发送类工具不执行，返回 null', () => {
  const t = '<tool_call>mcp__memory__read<arg_key>query</arg_key><arg_value>昨天</arg_value></tool_call>';
  assert.equal(extractTextSend(t), null);
});

test('messages 写成裸文本时退化成整段字符串', () => {
  const t = '<tool_call>qq_send_message<arg_key>key</arg_key><arg_value>private:1</arg_value><arg_key>messages</arg_key><arg_value>一段没有引号的裸文本</arg_value></tool_call>';
  const out = extractTextSend(t);
  assert.deepEqual(out.messages, ['一段没有引号的裸文本']);
});

test('isOnlyTextToolCalls：只剩工具调用为真，混了人话为假', () => {
  assert.equal(isOnlyTextToolCalls(SAMPLE), true);
  assert.equal(isOnlyTextToolCalls('我先说一句人话 ' + SAMPLE), false);
  assert.equal(isOnlyTextToolCalls('普通正文'), false);
});

// ── 2026-12-20 新增：qfmodel 实测的「函数标签」形态 ──────────────────────
// 原文抄自它真实回复（scripts/probe-tool-calling.mjs 产出），只把必须的闭合标签
// 用拼接写出来，避免脚本里出现嵌套标签导致的可读性问题。
const T = '<';
const CT = '<' + '/';
const FN_SAMPLE =
  T + 'tool_call> ' + T + 'function=hub_call> ' +
  T + 'parameter=name> qq_say ' + CT + 'parameter> ' +
  T + 'parameter=arguments> {"place":"private:<qq-id>","text":"在"}' + CT + 'parameter> ' +
  CT + 'function> ' + CT + 'tool_call>';

test('函数标签形态：拆开 hub_call，认出 qq_say 和它的 place/text', () => {
  const calls = parseTextToolCalls(FN_SAMPLE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'qq_say');
  assert.equal(calls[0].viaHub, 'hub_call');
  assert.equal(calls[0].args.place, 'private:<qq-id>');
  assert.equal(calls[0].args.text, '在');
});

test('函数标签形态：extractTextSend 能捞出要发给谁、发什么', () => {
  const out = extractTextSend(FN_SAMPLE);
  assert.ok(out, '应当认出这是一次发送');
  assert.equal(out.key, 'private:<qq-id>');
  assert.deepEqual(out.messages, ['在']);
  assert.equal(out.tool, 'qq_say');
});

test('函数标签形态：裸文本参数（不带 JSON 引号）也能发', () => {
  const t =
    T + 'tool_call> ' + T + 'function=qq_say> ' +
    T + 'parameter=place> private:1 ' + CT + 'parameter> ' +
    T + 'parameter=text> 我在呢 ' + CT + 'parameter> ' +
    CT + 'function> ' + CT + 'tool_call>';
  const out = extractTextSend(t);
  assert.equal(out.key, 'private:1');
  assert.deepEqual(out.messages, ['我在呢']);
});

test('函数标签形态：非发送类（my_day）绝不代发', () => {
  const t =
    T + 'tool_call> ' + T + 'function=my_day> ' + CT + 'function> ' + CT + 'tool_call>';
  assert.equal(extractTextSend(t), null);
});

test('函数标签形态：只剩调用时判为「不是人话」', () => {
  assert.equal(isOnlyTextToolCalls(FN_SAMPLE), true);
  assert.equal(isOnlyTextToolCalls('我这就说 ' + FN_SAMPLE), false);
});

// 2026-12-20 配套：私聊开了正文代发后，纯调用文本绝不能被当代发内容发出去。
// 这条断言就是那天「老大收到一串 tool_call 标签」的防复发点。
test('纯工具调用文本必须被判为「不能当代发内容」', () => {
  assert.equal(isOnlyTextToolCalls(FN_SAMPLE), true, '纯函数标签 → 不代发');
  assert.equal(isOnlyTextToolCalls(SAMPLE), true, '纯老格式标签 → 不代发');
  assert.equal(isOnlyTextToolCalls('我在呢'), false, '正常人话 → 可以代发');
});

// 2026-12-20 晚：私聊现场 tool_call 标签 name 属性 + parameter 子标签 属性式外壳
// 原文抄自私聊会话 turn8/turn9：工具名在 tool_call 标签 name 属性，参数是 parameter 子标签。
const ATTR_SAMPLE =
  T + 'tool_call name="qq_say"> ' +
  T + 'parameter name="place"> private:<qq-id> ' + CT + 'parameter> ' +
  T + 'parameter name="text"> 好，那我先歇着，等你叫我。 ' + CT + 'parameter> ' +
  CT + 'tool_call>';

test('属性式 tool_call 标签：拆出工具名与 place/text 参数', () => {
  const calls = parseTextToolCalls(ATTR_SAMPLE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'qq_say');
  assert.equal(calls[0].args.place, 'private:<qq-id>');
  assert.equal(calls[0].args.text, '好，那我先歇着，等你叫我。');
});

test('属性式 tool_call 标签：extractTextSend 捞出私聊与正文', () => {
  const out = extractTextSend(ATTR_SAMPLE);
  assert.ok(out, '应当认出这是一次发送');
  assert.equal(out.key, 'private:<qq-id>');
  assert.deepEqual(out.messages, ['好，那我先歇着，等你叫我。']);
  assert.equal(out.tool, 'qq_say');
});

test('属性式外壳：纯调用判为非人话，混人话不算纯调用', () => {
  assert.equal(isOnlyTextToolCalls(ATTR_SAMPLE), true);
  assert.equal(isOnlyTextToolCalls('我先说一句 ' + ATTR_SAMPLE), false);
});
