// createTestSendRoutes 的装配 + 行为断言。
// 这是真实外发路径，断言的核心不是「能发出去」，而是**四道闸一道都不许跳过、顺序不许换**。
// 任何一道被漏掉，「控制台点一下」就变成绕过所有约束直接往 QQ 推消息。

import assert from 'node:assert/strict';
import { createTestSendRoutes } from '../src/console-routes/console-routes-test-send.js';

function makeDeps(over = {}) {
  const sent = [];
  const sent2 = [];
  const gates = [];
  const deps = {
    sendJson: (b, c) => sent.push({ b, c }),
    readBody: async () => ({ kind: 'group', id: '123', message: '你好' }),
    cfg: { allow: { groups: [123] } },
    STATE_DIR: '/tmp/state',
    cleanOutbound: (target, msg) => { gates.push(`clean:${target}`); return { ok: true, text: msg }; },
    guardEgress: () => { gates.push('egress'); return { ok: true, text: '干净文本' }; },
    allowed: () => { gates.push('allow'); return true; },
    modeAllowed: () => { gates.push('mode'); return true; },
    buildSdkOutSegments: (t) => { gates.push('segments'); return [{ type: 'text', data: { text: t } }]; },
    redactKnownTokensOnly: (t) => t,
    openRecallWindow: () => sent2.push('recall'),
    log: (m) => sent2.push(m),
    getCurrentMode: () => 'chat',
    getBot: () => ({
      sendPrivateMessage: async (id, segs) => { sent2.push(`private:${id}`); return { message_id: 'm-p' }; },
      sendGroupMessage: async (id, segs) => { sent2.push(`group:${id}`); return { message_id: 'm-g' }; }
    }),
    ...over
  };
  return { deps, sent, sent2, gates };
}

const url = { pathname: '/api/test-send', searchParams: new URLSearchParams() };

// 1. 只认 POST + 该路径
{
  const { deps } = makeDeps();
  const h = createTestSendRoutes(deps);
  assert.equal(h({ req: { method: 'GET' }, url }), false);
  assert.equal(h({ req: { method: 'POST' }, url: { pathname: '/api/test-send2' } }), false);
}

// 2. id 非法 / 消息为空 → 400，且不碰任何闸
{
  const { deps, sent, gates } = makeDeps({ readBody: async () => ({ kind: 'group', id: 'abc', message: 'x' }) });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 400);
  assert.equal(gates.length, 0, '参数不合法时一道闸都不该走');
}
{
  const { deps, sent } = makeDeps({ readBody: async () => ({ kind: 'group', id: '1', message: '   ' }) });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 400);
}
{
  const { deps, sent } = makeDeps({ readBody: async () => ({ kind: 'group', id: '0', message: 'x' }) });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 400, 'id=0 也要拒');
}

// 3. 洗文本不通过 → 403，后面三道闸不许再走
{
  const { deps, sent, gates } = makeDeps({
    cleanOutbound: () => ({ ok: false, error: '包含敏感词' })
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 403);
  assert.equal(sent.at(-1).b.error, '包含敏感词');
  assert.ok(!gates.includes('egress'), '洗文本没过就不该走到出口检查');
}

// 4. 出口检查拦截 → 403，白名单/模式/发送都不许走
{
  const { deps, sent, gates, sent2 } = makeDeps({
    guardEgress: () => ({ ok: false, reason: '命中黑名单词' })
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 403);
  assert.match(sent.at(-1).b.error, /出口检查拦截.*命中黑名单词/);
  assert.ok(!gates.includes('allow'), '出口检查拦了就不该看白名单');
  assert.equal(sent2.filter((x) => String(x).startsWith('group:')).length, 0, '绝不能真发');
}

// 5. 不在白名单 → 403，不发送
{
  const { deps, sent, sent2 } = makeDeps({ allowed: () => false });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 403);
  assert.match(sent.at(-1).b.error, /不在白名单/);
  assert.equal(sent2.filter((x) => String(x).startsWith('group:')).length, 0);
}

// 6. 模式不允许 → 403，且报错里带上当前模式（否则排查时不知道是哪个模式拦的）
{
  const { deps, sent, sent2 } = makeDeps({ modeAllowed: () => false, getCurrentMode: () => 'sleep' });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 403);
  assert.match(sent.at(-1).b.error, /sleep/);
  assert.equal(sent2.filter((x) => String(x).startsWith('group:')).length, 0);
}

// 7. 全过：私聊走 sendPrivateMessage、群聊走 sendGroupMessage，且用的是出口检查后的文本
{
  const { deps, sent, gates, sent2 } = makeDeps();
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.deepEqual(gates, ['clean:group:123', 'egress', 'allow', 'mode', 'segments'], '四道闸顺序必须是这样');
  assert.ok(sent2.includes('group:123'));
  assert.equal(sent.at(-1).b.ok, true);
  assert.equal(sent.at(-1).b.message_id, 'm-g');
}
{
  const { deps, sent, sent2 } = makeDeps({ readBody: async () => ({ kind: 'private', id: '9', message: 'hi' }) });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.ok(sent2.includes('private:9'));
  assert.equal(sent.at(-1).b.kind, 'private');
}

// 8. kind 不是 private 就一律当 group（控制台可能传空）
{
  const { deps, sent, sent2 } = makeDeps({ readBody: async () => ({ kind: '', id: '9', message: 'hi' }) });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).b.kind, 'group');
  assert.ok(sent2.includes('group:9'));
}

// 9. 有 message_id 才开撤回窗口；没有就不开（否则撤不回还会记一笔假账）
{
  const { deps, sent2 } = makeDeps();
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.ok(sent2.includes('recall'), '有 mid 必须开撤回窗口');
}
{
  const { deps, sent2 } = makeDeps({
    getBot: () => ({ sendGroupMessage: async () => ({}) })
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.ok(!sent2.includes('recall'), '没 mid 不许开撤回窗口');
}

// 10. 开撤回窗口本身抛错不影响发送结果（记账失败不许让用户以为没发出去）
{
  const { deps, sent } = makeDeps({ openRecallWindow: () => { throw new Error('账本坏了'); } });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).b.ok, true, '记账失败不影响发送成功');
}

// 11. 发送本身抛错 → 500 且带原始信息
{
  const { deps, sent } = makeDeps({
    getBot: () => ({ sendGroupMessage: async () => { throw new Error('连接断了'); } })
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 500);
  assert.match(sent.at(-1).b.error, /发送失败.*连接断了/);
}

// 12. bot 为 null 时走 catch 变 500（不是 503 —— 原逻辑没有 503 这条分支，不许"改进"）
{
  const { deps, sent } = makeDeps({ getBot: () => null });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 500);
}

// 13. getCurrentMode 每次调用现取（不是注入那一刻的快照）
{
  let mode = 'chat';
  const { deps, sent } = makeDeps({
    modeAllowed: (k, kind, id, cfg, m) => m === 'chat',
    getCurrentMode: () => mode
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).b.ok, true);
  mode = 'sleep';
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).c, 403, '模式变了必须立刻反映，不能还用启动时的值');
}

// 14. 审计 actor 必须是「小吉(测试)」，且日志文案点明测试通道
// 现场踩坑（2026-12-26 17:22/17:25）：两次测试发送都签成「小吉」，用户以为她莫名其妙连问「在吗」，
// 翻她的 DSH 会话却找不到 —— 测试消息和三她本人说的话在审计里必须分得开。
{
  const seen = {};
  const logs = [];
  const { deps, sent } = makeDeps({
    guardEgress: (dir, req) => { seen.who = req.who; seen.target = req.target; return { ok: true, text: '干净文本' }; },
    log: (m) => logs.push(m)
  });
  const h = createTestSendRoutes(deps);
  await h({ req: { method: 'POST' }, url });
  assert.equal(sent.at(-1).b.ok, true);
  assert.equal(seen.who, '小吉(测试)', '测试发送在出口审计里不能冒充她本人');
  assert.equal(seen.target, '123', '审计仍要记真实目标');
  // 2026-12-26 审查建议（66e480f:212 收低）：原来是全局否定 `!logs.some(m => /成功$/.test(m))`——
  // 任何一行以「成功」结尾就红，别的正常业务日志也会被牵连；而且它证明不了「测试通道那条」写成了什么。
  // 改成先定位测试通道那一行，再只对那一行判否定（正向定位 + 定点否定）。
  // 2026-12-26 收低建议（a741da0:213）：find 只取第一行，多行测试通道日志时后面的没被检查。
  // 改为全取 + 逐行判否定，行数涨了就都验到。
  const testLines = logs.filter((m) => m.includes('测试通道'));
  assert.ok(testLines.length > 0, '日志要点明这是测试通道发的');
  for (const testLine of testLines) {
    assert.ok(!/成功$/.test(testLine), `测试通道那条日志不能只以「成功」结尾，那和她本人的发送记录长得一样：${testLine}`);
  }
}

console.log('✓ test-test-send-routes：14 组断言通过');