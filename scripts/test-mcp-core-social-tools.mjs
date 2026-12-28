// mcp-snowluma-tools-core-social 的直测（2026-12-15 第十一刀搬出的主链路 12 个工具）。
// 这族有一个特殊机制：旧只读工具（qq_list_groups / qq_get_group_history）只在 closed-agent
// 模式或读不到模式文件时才注册。所以期望值必须跟着 state/mode.json 走，不能写死。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { registerCoreSocialTools } from '../src/mcp/mcp-snowluma-tools-core-social.mjs';

function harness() {
  const tools = [];
  registerCoreSocialTools({ tool: (...args) => tools.push(args) });
  return tools;
}

const mode = (() => {
  try {
    return String(JSON.parse(fs.readFileSync('D:/qq-bridge/state/mode.json', 'utf8'))?.mode ?? '').trim();
  } catch { return ''; }
})();
const legacyOn = mode === '' || mode === 'closed-agent';

test('核心社交工具都在；旧只读工具跟着桥接模式走', () => {
  const names = harness().map((t) => t[0]);
  const always = ['qq_status', 'qq_list_friends', 'qq_get_group_members', 'qq_send_group_message', 'qq_reply', 'qq_send_private_message', 'qq_guide_search', 'qq_guide_read', 'qq_recall_old_chat', 'qq_digest_write'];
  for (const n of always) assert.ok(names.includes(n), `${n} 没注册`);
  assert.equal(names.includes('qq_list_groups'), legacyOn, `mode=${mode} 时 qq_list_groups 应${legacyOn ? '' : '不'}注册`);
  assert.equal(names.includes('qq_get_group_history'), legacyOn, `mode=${mode} 时 qq_get_group_history 应${legacyOn ? '' : '不'}注册`);
});

test('每个注册出来的工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 6, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('三个发送工具都要 message + token，且能带引用消息 id', () => {
  for (const name of ['qq_send_group_message', 'qq_reply', 'qq_send_private_message']) {
    const shape = harness().find((t) => t[0] === name)[2];
    assert.ok('message' in shape, `${name} 缺 message`);
    assert.ok('token' in shape, `${name} 缺 token`);
    assert.ok('replyToMessageId' in shape, `${name} 缺 replyToMessageId`);
  }
});

test('qq_status 不带参数（空参数表）——它只读登录态，不该要令牌', () => {
  const shape = harness().find((t) => t[0] === 'qq_status')[2];
  assert.deepEqual(Object.keys(shape), []);
});