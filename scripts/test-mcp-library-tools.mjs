// mcp-snowluma-tools-library 的直测（2026-12-15 第十刀搬出的图书馆 2 个工具 + 8 个 kb 辅助函数）。
// 重点不是工具数量，而是 kbDesensitize：她的消息有「别漏底」约束，图书馆返回的东西不能带本机路径。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerLibraryTools, kbClip, kbDesensitize } from '../src/mcp/mcp-snowluma-tools-library.mjs';

function harness() {
  const tools = [];
  registerLibraryTools({ tool: (...args) => tools.push(args) });
  return tools;
}

test('注册 2 个工具：先登记、再检索', () => {
  assert.deepEqual(harness().map((t) => t[0]), ['qq_library_followup', 'qq_library_lookup']);
});

test('qq_library_lookup 的参数是 query/project/limit', () => {
  const shape = harness().find((t) => t[0] === 'qq_library_lookup')[2];
  assert.deepEqual(Object.keys(shape).sort(), ['limit', 'project', 'query']);
});

test('kbDesensitize：Windows 盘符路径、家目录、斜杠路径都不能原样漏出去', () => {
  const out = kbDesensitize('改了 /srv/\qq-bridge\\src\\bridge.js 和 /home/wyz/x.md，见 /home/user\\.workbuddy');
  assert.ok(!//srv/\/.test(out), '盘符路径漏了');
  assert.ok(!//home/user '用户目录漏了');
  assert.ok(!/\/home\/wyz\//.test(out), 'unix 家目录漏了');
});

test('kbDesensitize：没路径的普通中文原样保留（别把内容也抹了）', () => {
  const s = '症状：控制台签到总览 404\n根因：形参实参各自漂了';
  assert.equal(kbDesensitize(s), s);
});

test('kbClip：超长截断、短文本不动', () => {
  const long = 'a'.repeat(500);
  const clipped = kbClip(long, 100);
  assert.ok(clipped.length <= 120, `截断后还是 ${clipped.length} 字`);
  assert.ok(clipped.startsWith('a'.repeat(100)));
  assert.equal(kbClip('短文本', 100), '短文本');
});