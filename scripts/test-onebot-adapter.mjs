// OneBot 提供商抽象层 —— 端到端可行性测试。
//
// 覆盖四件事：
//   1. resolveProvider：默认/非法值回落 snowluma，generic 生效。
//   2. 默认 snowluma：走真实 discoverSnowLumaConnection（读运行中的 SnowLuma 配置），断言 ok。
//   3. generic 静态 token：用运行中的 SnowLuma 的端点+token 验证，断言 ok（证明 generic 路径能通）。
//   4. 通用客户端 OneBotWsClient：真连端口 3001（运行中的 SnowLuma，标准 OneBot v11），
//      断言可 open + 收到事件 + getLoginInfo 成功 —— 证明「切到 generic 接标准 OneBot v11」真实可行。
//
// 默认路径（snowluma）行为不变由 1+2 保证；切换可行性由 3+4 保证。整个过程只读、不改配置、不重启桥接。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SnowLumaWebSocketClient } from '@snowluma/sdk';
import { resolveProvider, resolveOneBotAuth, createOneBotClient } from '../src/onebot-provider.js';
import { OneBotWsClient } from '../src/onebot-ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const cfgFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

test('resolveProvider：默认与非法值回落 snowluma，generic 生效', () => {
  assert.equal(resolveProvider({}), 'snowluma');
  assert.equal(resolveProvider({ onebotProvider: 'napcat' }), 'snowluma');
  assert.equal(resolveProvider({ onebotProvider: 'GENERIC' }), 'generic');
});

test('createOneBotClient：默认返回 SnowLuma 客户端，generic 返回通用客户端', () => {
  assert.ok(createOneBotClient({ cfg: cfgFile }) instanceof SnowLumaWebSocketClient, '默认应返回 SnowLumaWebSocketClient');
  const g = createOneBotClient({ cfg: { onebotProvider: 'generic', onebot: { wsUrl: 'ws://x', httpUrl: 'http://x', accessToken: '' } } });
  assert.ok(g instanceof OneBotWsClient, 'generic 应返回 OneBotWsClient');
});

test('默认 snowluma：走真实发现返回 ok', async () => {
  const r = await resolveOneBotAuth({ cfg: cfgFile, timeoutMs: 5000 });
  assert.equal(r.ok, true, 'snowluma 发现应成功: ' + (r.error || ''));
  assert.ok(r.token, '应拿到 http token');
  assert.ok(r.wsToken, '应拿到 ws token');
  assert.equal(r.source !== 'config.onebot', true, 'snowluma 来源不应是 config.onebot');
});

test('generic：静态 token 经 get_login_info 验证返回 ok', async () => {
  const cfg = {
    onebotProvider: 'generic',
    onebot: {
      wsUrl: cfgFile.snowluma.wsUrl,
      httpUrl: cfgFile.snowluma.httpUrl,
      accessToken: cfgFile.snowluma.accessToken
    }
  };
  const r = await resolveOneBotAuth({ cfg, timeoutMs: 5000 });
  assert.equal(r.ok, true, 'generic 静态 token 应验证通过: ' + (r.error || ''));
  assert.equal(r.source, 'config.onebot');
  assert.ok(r.self && (r.self.user_id != null || r.self.nickname), '应拿到登录账号信息');
});

test('通用客户端可真连 OneBot v11 服务（对运行中的 SnowLuma 验证协议正确）', async () => {
  // SnowLuma 把 HTTP token 与 WS token 分成两个值；config.json 存的是 HTTP token。
  // 真连 WS 端口必须用 discover 出来的 WS token；HTTP API 则要用 HTTP token。
  const disc = await resolveOneBotAuth({ cfg: cfgFile, timeoutMs: 5000 });
  assert.equal(disc.ok, true, '发现应成功');
  const client = new OneBotWsClient({
    url: disc.wsUrl || cfgFile.snowluma.wsUrl,
    accessToken: disc.wsToken || cfgFile.snowluma.accessToken, // 用 WS token 握手
    httpUrl: disc.baseUrl || cfgFile.snowluma.httpUrl
  });
  const events = [];
  let opened = false;
  client.on('open', () => { opened = true; });
  client.onEvent((e) => { events.push(e); });
  client.on('error', () => {});
  client.connect();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && (!opened || events.length === 0)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(opened, true, '通用客户端应成功 open（证明 WS 握手 + Bearer 鉴权对 OneBot v11 生效）');
  assert.ok(events.length > 0, '应至少收到一个 OneBot 事件（证明事件解析正确）');

  // 验证 HTTP API 路径：切回 HTTP token 后再 getLoginInfo
  client.accessToken = disc.token;
  const login = await client.getLoginInfo();
  assert.ok(login && (login.nickname || login.user_id != null), 'getLoginInfo 应返回账号信息');

  // 顺便验证消息分发订阅注册不抛
  assert.doesNotThrow(() => { client.onPrivateMessage(() => {}); client.onGroupMessage(() => {}); client.onNotice('notify', () => {}); client.onBotStatus(() => {}); });

  client.close(1000, 'test');
}, 15000);
