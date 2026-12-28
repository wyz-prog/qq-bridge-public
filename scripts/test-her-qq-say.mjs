// her-qq-say 的策略回归（2026-12-19）
//
// 为什么补：这个插件让"家里那个她"也能往 QQ 群说话，一旦策略错了就是刷屏/两边同时开口。
// 只测纯函数 decideSend（不联网、不发消息），把四道闸逐条钉死。
//
// 跑法：node --test scripts/test-her-qq-say.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL('D:/agent-data/.dsh/plugins/her-qq-say/lib/index.js').href);
const { decideSend } = mod;

const NOW = 1_800_000_000_000;

test('白名单外的地方一律不发', () => {
  const r = decideSend({ place: 'group:123456789', text: '在吗', now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.reason, /名单/);
});

test('空话不发；太长不发', () => {
  assert.equal(decideSend({ place: 'group:<group-id>', text: '   ', now: NOW }).ok, false);
  assert.equal(decideSend({ place: 'group:<group-id>', text: '啊'.repeat(301), now: NOW }).ok, false);
});

test('同一个地方 45 秒内只许一条', () => {
  const sent = [{ place: 'group:<group-id>', text: '第一句', ts: NOW - 20_000 }];
  const r = decideSend({ place: 'group:<group-id>', text: '第二句', now: NOW, sent });
  assert.equal(r.ok, false);
  assert.match(r.reason, /等 \d+ 秒/);
  const ok = decideSend({ place: 'group:<group-id>', text: '第二句', now: NOW + 30_000, sent });
  assert.equal(ok.ok, true);
});

test('一小时最多 8 句', () => {
  const sent = Array.from({ length: 8 }, (_, i) => ({ place: 'group:<group-id>', text: `第${i}句`, ts: NOW - 100_000 - i * 1000 }));
  const r = decideSend({ place: 'group:<group-id>', text: '再来一句', now: NOW, sent });
  assert.equal(r.ok, false);
  assert.match(r.reason, /先歇会儿/);
});

test('十分钟内同一句话不重发（换地方也不行）', () => {
  const sent = [{ place: 'private:<qq-id>', text: '晚安，我去睡了', ts: NOW - 60_000 }];
  const r = decideSend({ place: 'group:<group-id>', text: ' 晚安，我去睡了 ', now: NOW, sent });
  assert.equal(r.ok, false);
  assert.match(r.reason, /已经发过/);
});

test('别处正在说话时挡回去（一个人不能同时站两处开口）', () => {
  const r = decideSend({ place: 'group:<group-id>', text: '我也在', now: NOW, sent: [], elsewhere: '你 5 秒前刚在私聊里说完话。' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /私聊里/);
});

test('正常一句话放行并带上清洗后的文本', () => {
  const r = decideSend({ place: 'group:<group-id>', text: '  我回来了   刚画完画 ', now: NOW, sent: [] });
  assert.equal(r.ok, true);
  assert.equal(r.text, '我回来了 刚画完画');
});
