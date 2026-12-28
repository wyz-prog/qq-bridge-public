// normalizeHistoryMessage 直测：selfUserId 传取值函数时，登录回调异步刷新后能实时反映到 isSelf；
// 传值（旧口径）固化不刷新。根因见 bridge-history-normalize.js 顶部注释。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNormalizeHistoryMessage } from '../src/bridge-history-normalize.js';

const depsBase = {
  stickerLabel: () => '[表情]',
  truncateText: (t) => String(t),
  truncateTextTail: (t) => String(t),
  HISTORY_MESSAGE_FLAG: '__history_flag',
  aiSent: { wasSentByBridge: () => false },
  cfg: { ownerQQ: '' },
};

const msg = {
  message_id: 'm1',
  time: 1700000000,
  sender: { user_id: 100, card: '她' },
  message: [{ type: 'text', data: { text: '你好' } }],
};

test('取值函数：登录后 selfUserId 刷新，isSelf 实时变 true', () => {
  let selfId = '';
  const norm = createNormalizeHistoryMessage({ ...depsBase, selfUserId: () => selfId });

  const before = norm(msg, 'owner');
  assert.equal(before.isSelf, false, '未登录（空号）时不算自己');

  selfId = '100'; // 登录回调 getLoginInfo().then 后异步刷新 scope.selfUserId
  const after = norm(msg, 'owner');
  assert.equal(after.isSelf, true, '刷新后同号消息判为自己');
});

test('旧口径传值：实例创建时固化，后续外部变量变了不刷新', () => {
  let selfId = '';
  // 工厂收到的是字符串快照，不是函数，登录后即使外部 selfId 变了也传不进已建实例。
  const norm = createNormalizeHistoryMessage({ ...depsBase, selfUserId: selfId });

  selfId = '100';
  const out = norm(msg, 'owner');
  assert.equal(out.isSelf, false, '按值固化，不会随外部变量刷新');
});

test('selfUserId 为空时不炸，isSelf=false', () => {
  const norm = createNormalizeHistoryMessage({ ...depsBase, selfUserId: () => '' });
  const out = norm(msg, 'owner');
  assert.equal(out.isSelf, false);
  assert.equal(out.userId, '100');
});
