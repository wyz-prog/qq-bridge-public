// console-routes/media-send-shared.js 的四个工具直测。
// 为什么需要：这四个函数 2026-12-28 从 console-routes-media-send.js 搬出来（那个文件 787/800 行），
// 搬错的表现是「发消息被限频误拦 / 引用解析回错文案 / 自己的气泡不记账」——都要真实发消息才看得出来。
// 这里用假 d、假 st 直接钉：限频上限、占位退还、气泡裁剪、引用解析的三种分支。
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReplyCtx, takeSendSlot, dropSendSlot, pushSelfBubble } from '../src/console-routes/media-send-shared.js';

test('takeSendSlot：按分钟/小时上限拦，占到的名额落进 sendTimes 且 500 条封顶', () => {
  const st = { sendTimes: [] };
  const now = 1_000_000;
  assert.equal(takeSendSlot(st, { maxSendPerMinute: 2 }, now), true);
  assert.equal(takeSendSlot(st, { maxSendPerMinute: 2 }, now + 1), true);
  assert.equal(takeSendSlot(st, { maxSendPerMinute: 2 }, now + 2), false, '超过每分钟 2 条应拒');
  // 一小时后窗口滑过去，又能发
  assert.equal(takeSendSlot(st, { maxSendPerMinute: 2 }, now + 3_600_001), true);
  // 上限 0 视为不限
  const free = { sendTimes: [] };
  for (let i = 0; i < 5; i += 1) assert.equal(takeSendSlot(free, {}, now + i), true);
  // 封顶：塞 600 条旧记录后再占，长度不超过 500
  const bulk = { sendTimes: Array.from({ length: 600 }, (_, i) => now - 10_000_000 + i) };
  takeSendSlot(bulk, {}, now);
  assert.equal(bulk.sendTimes.length <= 500, true, `应裁到 500 以内，实际 ${bulk.sendTimes.length}`);
});

test('takeSendSlot：按小时上限拦（分钟窗口已过、小时内仍满）', () => {
  const st = { sendTimes: [] };
  const now = 5_000_000;
  assert.equal(takeSendSlot(st, { maxSendPerHour: 1 }, now), true);
  assert.equal(takeSendSlot(st, { maxSendPerHour: 1 }, now + 120_000), false, '一小时内第 2 条应拒');
  assert.equal(takeSendSlot(st, { maxSendPerHour: 1 }, now + 3_600_001), true);
});

test('dropSendSlot：把刚占的那一格退回来，没占过也不报错', () => {
  const st = { sendTimes: [100, 200, 300] };
  dropSendSlot(st, 200);
  assert.deepEqual(st.sendTimes, [100, 300]);
  dropSendSlot(st, 999);
  assert.deepEqual(st.sendTimes, [100, 300], '不存在的时刻不该改动数组');
});

test('pushSelfBubble：记自己发的消息，按 recentLimit 裁前、媒体列表落 hasMedia', () => {
  const st = { recentMessages: [] };
  const d = {
    truncateText: (t, n) => String(t ?? '').slice(0, n),
    getCfg: () => ({ socialV2: { context: { recentLimit: 2 } } }),
  };
  pushSelfBubble(d, st, { messageId: -1001, text: '第一条', media: [{ kind: 'image' }] });
  pushSelfBubble(d, st, { messageId: -1002, text: '第二条', sticker: 'x' });
  pushSelfBubble(d, st, { messageId: -1003, text: '第三条' });
  assert.equal(st.recentMessages.length, 2, 'recentLimit 2 应只留最后两条');
  assert.equal(st.recentMessages[1].messageId, '-1003');
  assert.equal(st.recentMessages[0].isSelf, true);
  assert.equal(st.recentMessages[0].hasMedia, false);
  const first = { recentMessages: [] };
  pushSelfBubble(d, first, { messageId: 1, text: 'x'.repeat(300), media: [{ kind: 'image' }] });
  assert.equal(first.recentMessages[0].text.length, 200, '正文应截到 200');
  assert.equal(first.recentMessages[0].hasMedia, true);
  assert.equal(first.recentMessages[0].media.length, 1);
});

test('resolveReplyCtx：没传 replyToMessageId 视为不引用；非法 id 回 400；解析失败按 shortHint 给两份文案', async () => {
  const calls = [];
  const d = {
    sendJson: (body, code) => calls.push({ body, code }),
    getSocialV2State: () => ({}),
    resolveReplyTargetV2: async () => null,
  };
  // 1) 不引用
  assert.deepEqual(await resolveReplyCtx(d, 'k', 'private', 1, undefined), { ok: true, quoted: null, messageId: undefined });
  assert.equal(calls.length, 0);
  // 2) 非法 id
  assert.deepEqual(await resolveReplyCtx(d, 'k', 'private', 1, '0'), { ok: false });
  assert.equal(calls.at(-1).code, 400);
  assert.match(calls.at(-1).body.error, /必须是非零整数/);
  // 3) 解析不到 + shortHint 的短文案
  assert.deepEqual(await resolveReplyCtx(d, 'k', 'private', 1, '12', { shortHint: true }), { ok: false });
  assert.doesNotMatch(calls.at(-1).body.error, /qq_get_message_detail/, 'shortHint 时不该提工具名');
  // 4) 解析不到 + 默认长文案
  await resolveReplyCtx(d, 'k', 'private', 1, '-12');
  assert.match(calls.at(-1).body.error, /qq_get_message_detail/, '默认文案要指出可用哪个工具查');
  // 5) 解析成功
  const ok = {
    sendJson: () => {},
    getSocialV2State: () => ({ s: 1 }),
    resolveReplyTargetV2: async () => ({ info: { sender: '路人' }, messageId: '33' }),
  };
  assert.deepEqual(await resolveReplyCtx(ok, 'k', 'group', 7, ' 33 '), {
    ok: true, quoted: { sender: '路人' }, messageId: '33',
  });
});
