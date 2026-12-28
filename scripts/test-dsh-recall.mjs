// 旧话本检索回归（2026-11-17）
//
// 守的是什么：qq_recall_old_chat → /api/socialV2/recall → dsh-recall.searchOldChat
// 这条链路靠「从 DSH 会话归档里剥人话」成立。归档里三种行最容易剥错：
//   ① user/message 是整段唤醒提示（含宪法/当前时间）——不能把提示词当人话；
//   ② user/message 带【本次消息快照】——只要快照里的 text，不要外面的规则；
//   ③ tool/call 的 qq_send_message 才是她自己发出去的话（reserved2 下正文不发），
//      而且要按 arguments.key 过滤，别把她串门发的群消息算进私聊。
// 另外钉住：关键词切分、时间窗过滤、无会话时不炸。
import assert from 'node:assert/strict';
import {
  extractHumanText, parseSessionText, queryTokens, searchOldChat,
} from '../src/dsh/dsh-recall.js';

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed += 1; }
  catch (error) { console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); failed += 1; }
}

const line = (obj) => JSON.stringify(obj);

console.log('\n[1] extractHumanText');
check('bootstrap 提示词不算人话', () => {
  assert.equal(extractHumanText('【当前时间】2026/11/17（周二）\n\n【宪法全文 · 最高优先级】……'), '');
});
check('快照里只取 text 字段', () => {
  const raw = '【会话令牌】abc\n\n【本次消息快照】\n{"messages":[{"seq":1,"text":"睡了没","who":"老大"}],"unreadCount":1}\n以上消息已提供';
  assert.equal(extractHumanText(raw), '睡了没');
});
check('普通文本原样保留并压空白', () => {
  assert.equal(extractHumanText('  明天  去游泳 '), '明天 去游泳');
});
check('mnemon 运行时记忆快照不算人话', () => {
  assert.equal(extractHumanText('MNEMON RUNTIME MEMORY SNAPSHOT\nUSER.md (user profile)\n<runtime-memory-file name="USER.md">\n在意 API 成本'), '');
});

console.log('\n[2] parseSessionText');
const KEY = 'private:<qq-id>';
const text = [
  line({ type: 'user/message', time: 1000, data: { content: [{ type: 'text', text: '【当前时间】……【宪法全文】……' }] } }),
  line({ type: 'user/message', time: 2000, data: { content: [{ type: 'text', text: '【本次消息快照】\n{"messages":[{"text":"今晚吃白饭"},{"text":"八点见"}]}' }] } }),
  line({ type: 'assistant/message', time: 2500, data: { content: [{ type: 'text', text: '我现在应该回她一句' }] } }),
  line({ type: 'tool/call', time: 3000, data: { name: 'mcp__snowluma__qq_send_message', arguments: JSON.stringify({ key: KEY, messages: '["吃了","八点我等你"]' }) } }),
  line({ type: 'tool/call', time: 3500, data: { name: 'mcp__snowluma__qq_send_message', arguments: JSON.stringify({ key: 'group:<group-id>', messages: '["群里的冒泡"]' }) } }),
  line({ type: 'tool/call', time: 4000, data: { name: 'mcp__snowluma__qq_get_recent_messages', arguments: JSON.stringify({ key: KEY }) } }),
  'not-json 行也要跳过',
].join('\n');
const msgs = parseSessionText(text, KEY);
check('不把 bootstrap 提示词当聊天', () => assert.ok(!msgs.some((m) => m.text.includes('宪法'))));
check('快照里的人话进 other', () => {
  assert.deepEqual(msgs.filter((m) => m.role === 'other').map((m) => m.text), ['今晚吃白饭 / 八点见']);
});
check('qq_send_message 的 messages 进 self', () => {
  assert.deepEqual(msgs.filter((m) => m.role === 'self').map((m) => m.text), ['吃了', '八点我等你']);
});
check('串门发到别的 key 的话不算进来', () => assert.ok(!msgs.some((m) => m.text.includes('群里的冒泡'))));
check('内心独白（assistant/message）不算聊天', () => assert.ok(!msgs.some((m) => m.text.includes('回她一句'))));
check('按时间升序', () => {
  const ats = msgs.map((m) => m.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b));
});

console.log('\n[3] queryTokens');
check('整串与 2 字窗都进（≥2 字才算）', () => {
  const t = queryTokens('上周说的游泳');
  assert.ok(t.includes('上周说的游泳'));
  assert.ok(t.includes('游泳'));
  assert.ok(t.every((x) => x.length >= 2));
});
check('空查询返回空', () => assert.equal(queryTokens('  ').length, 0));

console.log('\n[4] searchOldChat 边界');
check('没有会话 ids 时安全返回 0 条', () => {
  const r = searchOldChat({ key: KEY, query: '游泳', sessionIds: [], now: 5000 * 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.count, 0);
});
check('非法 sessionId 不会被当成路径', () => {
  const r = searchOldChat({ key: KEY, query: '游泳', sessionIds: ['../../etc/passwd'], now: Date.now() });
  assert.equal(r.ok, true);
  assert.equal(r.scanned, 0);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);
