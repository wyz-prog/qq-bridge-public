// 回合工具事件层的工具名口径：发送判定 + QQ 意图集提取（2026-12-20）。
// 背景：聊天侧 QQ 工具早已换成裸名插件（qq_say/tell_him），旧正则只认 mcp__snowluma__ 前缀，
// 导致成功的 qq_say 没进意图集 → 桥误判"没调工具"走兜底转发（重复发/独白外泄/表情变字符）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSendToolName } from '../src/text/text-tool-call-salvage.js';

// 与 src/bridge-stage-07.js 的 QQ_TOOL_RE 保持同口径（意图集提取）。
const QQ_TOOL_RE = /^(?:mcp__snowluma__)?(qq_[a-z0-9_]+|tell_him)$/;
const qqShort = (name) => QQ_TOOL_RE.exec(String(name ?? ''))?.[1] ?? '';

test('发送判定：裸名现在在用的发送工具认得出', () => {
  for (const n of ['qq_say', 'tell_him', 'qq_reply', 'qq_send_message', 'qq_send']) {
    assert.ok(isSendToolName(n), `应判发送工具: ${n}`);
  }
});

test('发送判定：旧 mcp__snowluma__ 前缀形态仍兼容', () => {
  assert.ok(isSendToolName('mcp__snowluma__qq_send_message'));
  assert.ok(isSendToolName('mcp__snowluma__qq_say'));
});

test('发送判定：只读/查询/生图类不算发送工具', () => {
  for (const n of ['list_photos', 'keep_photo', 'read_chat', 'generate_image', 'image_generate', 'go_there', 'my_day']) {
    assert.ok(!isSendToolName(n), `不应判发送工具: ${n}`);
  }
});

test('意图集提取：裸名 qq_say/tell_him 归入 QQ 通道', () => {
  assert.equal(qqShort('qq_say'), 'qq_say');
  assert.equal(qqShort('tell_him'), 'tell_him');
});

test('意图集提取：旧前缀剥掉前缀保留裸名', () => {
  assert.equal(qqShort('mcp__snowluma__qq_send_message'), 'qq_send_message');
});

test('意图集提取：非 QQ 通道工具不进集', () => {
  for (const n of ['list_photos', 'keep_photo', 'generate_image', 'image_generate', 'read_chat']) {
    assert.equal(qqShort(n), '', `不应进意图集: ${n}`);
  }
});
