// 判据：身份来源结构化校验 —— 照 dsh-world ecosystem/shared/identity.js
// 结构字段只从适配器拿，文本永不作身份源；speakerId 强制 channel: 命名空间。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await import('file://' + join(here, '..', 'src', 'identity/identity-guard.js').replace(/\\/g, '/'));
const { parseIdentity, conversationKey } = mod;

let pass = 0;
const ok = (name, fn) => { fn(); console.log('PASS ' + name); pass++; };

const good = {
  channel: 'qq', accountId: 'bot-1', conversationId: '<qq-id>',
  speakerId: 'qq:<qq-id>', speakerName: '老大', conversationType: 'group',
};

ok('I1 合法身份原样规范化返回', () => {
  const r = parseIdentity(good);
  assert.equal(r.channel, 'qq');
  assert.equal(r.speakerId, 'qq:<qq-id>');
  assert.equal(r.conversationType, 'group');
});

ok('I2 speakerId 必须带 channel: 命名空间', () => {
  assert.throws(() => parseIdentity({ ...good, speakerId: '3443939941' }), /namespace/i);
});

ok('I3 命名空间必须与 channel 一致', () => {
  assert.throws(() => parseIdentity({ ...good, speakerId: 'wechat:3443939941' }), /namespace/i);
});

ok('I4 四个必填字段缺失/非字符串/超长/含控制字符一律拒', () => {
  for (const k of ['channel', 'accountId', 'conversationId', 'speakerId']) {
    assert.throws(() => parseIdentity({ ...good, [k]: undefined }), new RegExp(k));
    assert.throws(() => parseIdentity({ ...good, [k]: 123 }), new RegExp(k));
    assert.throws(() => parseIdentity({ ...good, [k]: 'a'.repeat(257) }), new RegExp(k));
    assert.throws(() => parseIdentity({ ...good, [k]: 'ab\u0000cd' }), new RegExp(k));
  }
});

ok('I5 channel 只能是小写字母数字连字符', () => {
  assert.throws(() => parseIdentity({ ...good, channel: 'QQ' }), /channel/);
  assert.doesNotThrow(() => parseIdentity({ ...good, channel: 'qq-bridge', speakerId: 'qq-bridge:<qq-id>' }));
});

ok('I6 mentionIds 每个都带命名空间且 ≤64', () => {
  assert.doesNotThrow(() => parseIdentity({ ...good, mentionIds: ['qq:111', 'qq:222'] }));
  assert.throws(() => parseIdentity({ ...good, mentionIds: ['111'] }), /mentionIds/);
  assert.throws(() => parseIdentity({ ...good, mentionIds: Array.from({length: 65}, () => 'qq:1') }), /mentionIds/);
});

ok('I7 conversationType 仅 private/group', () => {
  assert.ok(parseIdentity({ ...good, conversationType: 'private' }).conversationType === 'private');
  assert.throws(() => parseIdentity({ ...good, conversationType: 'channel' }), /conversationType/);
});

ok('I8 conversationKey 由结构化字段拼，不含 speakerName/文本', () => {
  const a = parseIdentity(good);
  const b = parseIdentity({ ...good, speakerName: '改了称呼', speakerId: 'qq:999' });
  assert.equal(conversationKey(a), conversationKey(b), '同一会话 key 不随人或文本变');
  assert.notEqual(conversationKey(a), conversationKey(parseIdentity({ ...good, conversationId: '别的群' })));
});

ok('I9 接入点: stage-17 已 import 并注册到 bootstrap', () => {
  const b = readFileSync(join(here, '..', 'src', 'bridge-stage-17.js'), 'utf8');
  assert.match(b, /from '\.\/identity\/identity-guard\.js'/);
  assert.match(b, /installAll\(\{[\s\S]{0,400}identityGuard:/);
});

console.log(`RESULT ${pass}/9 PASS`);
