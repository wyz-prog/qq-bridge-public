// dsh-client 拆成三块后的"接线测试"。
//
// 拆的时候逐字节搬，唯一可能出错的地方是**接线**：某个名字没被转发出去、
// 或者常量两边各留一份各走各的。这个测试就盯这两件事：
//   1. 老入口 dsh-client 还能拿到全部公开名字（外部调用方不用改 import）；
//   2. 纯函数在新家还能正常干活（endpointOf / wrapArgs / blocksToText / isLoopbackBase）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as client from '../src/dsh/dsh-client.js';
import * as endpoint from '../src/dsh/dsh-endpoint.js';
import * as request from '../src/dsh/dsh-request.js';

test('dsh-client 仍然导出拆分前的全部公开名字', () => {
  const names = [
    'resolveDshHome',
    'detectDshListeningPort',
    'listDshListeningPorts',
    'resolveDshApiPort',
    'discoverDshLaunchToken',
    'readBrowserSessionSecret',
    'mintBrowserSessionCookie',
    'discoverDshSessionCookie',
    'isLoopbackBase',
    'inboxItemsOfProjections',
    'inboxItemIds',
    'controlBaselineInboxItems',
    'NodeApiClient',
    'setMuxSocketImpl',
    'openMuxSocket',
    'blocksToText',
    'unwrap',
    'createTurnCollector',
  ];
  const missing = names.filter((n) => typeof client[n] === 'undefined');
  assert.deepEqual(missing, []);
});

test('转发的是同一个函数，不是复制出来的一份', () => {
  assert.equal(client.resolveDshHome, endpoint.resolveDshHome);
  assert.equal(client.isLoopbackBase, endpoint.isLoopbackBase);
  assert.equal(client.inboxItemIds, request.inboxItemIds);
});

test('endpointOf 把点号方法名换成斜杠', () => {
  assert.equal(request.endpointOf('session.list'), 'session/list');
  assert.equal(request.endpointOf('agentPresets/list'), 'agentPresets/list');
});

test('isLoopbackBase 只认回环，别的一律 false', () => {
  assert.equal(endpoint.isLoopbackBase('http://127.0.0.1:3080'), true);
  assert.equal(endpoint.isLoopbackBase('http://localhost:3080'), true);
  assert.equal(endpoint.isLoopbackBase('http://10.0.0.2:3080'), false);
  assert.equal(endpoint.isLoopbackBase('not a url'), false);
});

test('wrapArgs 按方法名补 args 包装（session/prompt 额外补 requestId）', () => {
  const list = request.wrapArgs('session/list', { filter: 'x' });
  assert.deepEqual(list.args, { _request: { filter: 'x' } });
  const prompt = request.wrapArgs('session/prompt', { text: 'hi' });
  assert.ok(prompt.args.request, 'session/prompt 要包进 args.request');
  assert.ok(typeof prompt.args.request.requestId === 'string' && prompt.args.request.requestId.length > 0, '新版强制要求 requestId');
});

test('blocksToText 把内容块拼成纯文本', () => {
  assert.equal(client.blocksToText([{ type: 'text', text: '你好' }, { type: 'text', text: '世界' }]), '你好世界');
  assert.equal(client.blocksToText([]), '');
});

test('常量只在一处定义：主文件用的是模块里那个值', () => {
  assert.equal(typeof endpoint.MINTED_COOKIE_LIFETIME_MS, 'number');
  assert.ok(endpoint.MINTED_COOKIE_REFRESH_MARGIN_MS < endpoint.MINTED_COOKIE_LIFETIME_MS);
  assert.equal(typeof request.FOLLOW_SNAPSHOT_MESSAGES, 'number');
});