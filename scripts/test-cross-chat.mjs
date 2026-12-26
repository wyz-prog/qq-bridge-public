// 跨私聊近况同步测试。跑法：node scripts/test-cross-chat.mjs
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0;
async function test(name, run) {
  let h;
  try {
    h = await bridgeHarness({ config: { socialV2: { crossChat: { enabled: true, windowMinutes: 60, perSide: 2, maxTotal: 4, ownPrivateKeys: [1111, 2222] } } } });
    await run(h);
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`FAIL  ${name}\n      ${e.message}`);
    process.exitCode = 1;
  } finally {
    try { await h?.close(); } catch {}
  }
}

const MIN = 60000;

await test('A 号聊过的内容出现在 B 号唤醒 prompt 里', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.bootstrapSent = true;
  a.recentMessages = [
    { sender: '我', text: '我今天考试好累', isSelf: true, time: Date.now() - 10 * MIN },
    { sender: '好友A', text: '那好好休息', isSelf: false, time: Date.now() - 9 * MIN }
  ];
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:2222', 'atMention');
  assert.ok(p.includes('【另一边的私聊】'), 'B 号 prompt 里没有 A 号的近况');
  assert.ok(p.includes('我今天考试好累'), '她说过的话没带过去');
  assert.ok(p.includes('…1111'), '没有标注来自哪个窗口');
});

await test('反向也通：B 号的近况注入 A 号', async (h) => {
  const b = h.getSocialV2State('private:2222');
  b.recentMessages = [{ sender: '我', text: '刚才在学画画', isSelf: true, time: Date.now() - 5 * MIN }];
  const a = h.getSocialV2State('private:1111');
  a.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:1111', 'atMention');
  assert.ok(p.includes('刚才在学画画'));
});

await test('另一个窗口超过时间窗 → 不注入', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '很久以前的事', isSelf: true, time: Date.now() - 90 * MIN }];
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:2222', 'atMention');
  assert.ok(!p.includes('很久以前的事'), '一小时前的旧消息还在被当近况带');
  assert.ok(!p.includes('【另一边的私聊】'));
});

await test('群聊不注入跨私聊近况', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '私事', isSelf: true, time: Date.now() - 2 * MIN }];
  const g = h.getSocialV2State('group:9999');
  g.bootstrapSent = true;
  const p = await h.buildWakePromptV2('group:9999', 'atMention');
  assert.ok(!p.includes('【另一边的私聊】'), '私事被带进了群里');
});

await test('数量与长度受限（预算保护）', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = Array.from({ length: 10 }, (_, i) => ({
    sender: '我', text: `消息${i}` + '啊'.repeat(60), isSelf: true, time: Date.now() - (20 - i) * MIN
  }));
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:2222', 'atMention');
  const lines = p.split('\n').filter((l) => l.startsWith('- （私聊'));
  assert.ok(lines.length <= 4, `注入了 ${lines.length} 条，超上限`);
  for (const l of lines) {
    const content = l.split('：')[1] || '';
    assert.ok(content.length <= 45, `单条 ${content.length} 字超截断`);
  }
});

await test('表情与空消息不占位', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [
    { sender: '我', text: '[表情:小丑]', isSelf: true, time: Date.now() - 3 * MIN },
    { sender: '我', text: '   ', isSelf: true, time: Date.now() - 3 * MIN },
    { sender: '我', text: '真话在这', isSelf: true, time: Date.now() - 2 * MIN }
  ];
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:2222', 'atMention');
  assert.ok(p.includes('真话在这'));
  assert.ok(!p.includes('[表情'), '表情占位消息被带了过去');
});

await test('bootstrap 轮不注入（引导轮已经很长）', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '近况', isSelf: true, time: Date.now() }];
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = false;
  const p = await h.buildWakePromptV2('private:2222', 'bootstrap');
  assert.ok(!p.includes('【另一边的私聊】'));
});

await test('出站消息缺 time 只有 at 也能取到', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '只有at字段', isSelf: true, at: Date.now() - 2 * MIN }];
  const b = h.getSocialV2State('private:2222');
  b.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:2222', 'atMention');
  assert.ok(p.includes('只有at字段'), '时间字段不统一导致漏带');
});

await test('关闭开关后完全不注入', async (h) => {
  const h2 = await bridgeHarness({ config: { socialV2: { crossChat: { enabled: false } } } });
  try {
    const a = h2.getSocialV2State('private:1111');
    a.recentMessages = [{ sender: '我', text: '不该出现', isSelf: true, time: Date.now() }];
    const b = h2.getSocialV2State('private:2222');
    b.bootstrapSent = true;
    const p = await h2.buildWakePromptV2('private:2222', 'atMention');
    assert.ok(!p.includes('不该出现'));
  } finally { await h2.close(); }
});

await test('自己窗口的消息不会重复带给自己', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '本窗口的近况', isSelf: true, time: Date.now() }];
  a.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:1111', 'atMention');
  assert.ok(!p.includes('【另一边的私聊】'), '本窗口消息被当成"另一边"带回来了');
});

// 2026-10-31：跨私聊近况只给老大自己的窗口（crossChat.ownPrivateKeys）注入——
// 第三方账号（如新加的白名单号）不该看到别的私聊窗口里说了什么。
await test('第三方私聊（不在 ownPrivateKeys）看不到别的窗口', async (h) => {
  const a = h.getSocialV2State('private:1111');
  a.recentMessages = [{ sender: '我', text: '别的窗口的私事', isSelf: true, time: Date.now() - 2 * MIN }];
  const c = h.getSocialV2State('private:<qq-id>');
  c.bootstrapSent = true;
  const p = await h.buildWakePromptV2('private:<qq-id>', 'atMention');
  assert.ok(!p.includes('【另一边的私聊】'), '第三方窗口不该拿到跨私聊近况');
  assert.ok(!p.includes('别的窗口的私事'));
});

console.log(`\n${pass} passed`);
