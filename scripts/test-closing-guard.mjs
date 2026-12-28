// 收尾口径守卫直测（2026-12-22）。
// 为什么单独有这份：老大报「私聊，收尾思考漏了，什么他这轮只发了一句梦游啥的」。
// 现场 state/bridge.log 22:59:46 与 22:59:47 连打两行「[收尾] 自己最后一句是收尾话
// （「那你睡吧，梦游记得看脚下」），注入『别再打招呼』口径」，而 seq3561（22:59:17 到）
// 是他之后新说的话、从没进过任何快照 —— 口径照发，模型就照做，把他那句新话敷衍成一句。
// 这份测试钉住的就是「他道别之后又开口 ⇒ 不得再注入收尾口径」这一条判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBuildSelfClosingLine } from '../src/bridge-build-self-closing-line.js';

const END_RE = /晚安|睡吧|睡了|先睡|拜拜|再见/;

function build(overrides = {}) {
  const logs = [];
  const fn = createBuildSelfClosingLine({
    EXPLICIT_END_RE: END_RE,
    log: (s) => logs.push(String(s)),
    NO_META_NARRATION: '',
    cfg: { socialV2: { closing: { enabled: true } } },
    SELF_CLOSING_WINDOW_MS: 60 * 60 * 1000,
    ...overrides,
  });
  return { fn, logs };
}

const selfBye = (seq) => ({
  isSelf: true,
  seq,
  time: Date.now() - 1000,
  text: '那你睡吧，梦游记得看脚下',
});

test('他在这句道别之后又说了话（seq 更大）→ 不注入收尾口径', () => {
  const { fn, logs } = build();
  const out = fn('private:t', {
    recentMessages: [selfBye(300)],
    unread: [{ isSelf: false, seq: 301, time: Date.now() - 500, text: '我不睡，还想再聊会儿' }],
  });
  assert.equal(out, '', '他刚说过话就是真实对话，不是收尾，口径必须为空');
  assert.ok(
    logs.some((l) => l.includes('他在这句道别之后又说了话')),
    '要能区分是「他后面又说话」这条分支，而不是别的分支提前 return',
  );
});

test('未读里只有比他道别更早的消息 → 仍注入收尾口径', () => {
  const { fn } = build();
  const out = fn('private:t', {
    recentMessages: [selfBye(300)],
    unread: [{ isSelf: false, seq: 290, time: Date.now() - 9000, text: '早先一句' }],
  });
  assert.ok(out.length > 0, '他之后没再开口，收尾口径照旧生效');
  assert.ok(out.includes('别再打招呼'), '口径正文不能被误删');
});

test('没有任何未读 → 仍注入收尾口径', () => {
  const { fn } = build();
  const out = fn('private:t', { recentMessages: [selfBye(300)], unread: [] });
  assert.ok(out.length > 0, '干净收尾场景不受守卫影响');
});

test('未读里是他自己发的（isSelf）不算他开口 → 仍注入', () => {
  const { fn } = build();
  const out = fn('private:t', {
    recentMessages: [selfBye(300)],
    unread: [{ isSelf: true, seq: 302, time: Date.now(), text: '我补一句' }],
  });
  assert.ok(out.length > 0, '只有对方的话才该拦住收尾口径');
});

test('道别太久了（超窗口）→ 不注入，与守卫无关', () => {
  const { fn } = build();
  const out = fn('private:t', {
    recentMessages: [{ isSelf: true, seq: 300, time: Date.now() - 7200_000, text: '晚安' }],
    unread: [],
  });
  assert.equal(out, '', '半小时前的晚安不算这次收尾');
});

test('自己最后一句不是道别语 → 什么都不注入', () => {
  const { fn } = build();
  const out = fn('private:t', {
    recentMessages: [{ isSelf: true, seq: 300, time: Date.now(), text: '今天天气不错' }],
    unread: [],
  });
  assert.equal(out, '', '没道别就谈不上「别再打招呼」');
});
