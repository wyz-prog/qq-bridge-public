#!/usr/bin/env node
// OneBot 出站公共段直测（2026-12-19）。这段是从三个发送器里搬出来的，搬错一行就是
// 「私聊发成群聊」「reply 段排到图片后面」这类线上事故，所以钉的是顺序与分支，不是覆盖率。
import assert from 'node:assert/strict';
import {
  replyToSegment, buildOutgoingSegments, oneBotAction, oneBotParams, deliverOneBot,
} from '../src/bridge-onebot-outgoing.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✗ ${name}\n    ${e.message}`);
  }
}

await t('replyToSegment: 空/undefined 一律不出 reply 段', () => {
  assert.equal(replyToSegment(undefined), null);
  assert.equal(replyToSegment(null), null);
  assert.equal(replyToSegment('   '), null);
});

await t('replyToSegment: 正整数与负数 id 都收（消息 id 可能为负）', () => {
  assert.deepEqual(replyToSegment('12345'), { type: 'reply', data: { id: '12345' } });
  assert.deepEqual(replyToSegment(' -7 '), { type: 'reply', data: { id: '-7' } });
});

await t('replyToSegment: 非整数一律抛，且文案含 replyToMessageId', () => {
  for (const bad of ['abc', '0', '1.5', '01']) {
    assert.throws(() => replyToSegment(bad), /replyToMessageId/, `应当拒绝 ${bad}`);
  }
});

await t('buildOutgoingSegments: reply 段必须在最前', () => {
  const segs = buildOutgoingSegments('9', [{ type: 'image', data: { file: 'x' } }]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].type, 'reply');
  assert.equal(segs[1].type, 'image');
});

await t('buildOutgoingSegments: 不 reply 时原样返回，不夹带空段', () => {
  const body = [{ type: 'image', data: { file: 'x' } }];
  assert.deepEqual(buildOutgoingSegments(undefined, body), body);
  assert.deepEqual(buildOutgoingSegments(null, []), []);
});

await t('oneBotAction: 只有 private 走私聊，其余一律群聊', () => {
  assert.equal(oneBotAction('private'), 'send_private_msg');
  assert.equal(oneBotAction('group'), 'send_group_msg');
  assert.equal(oneBotAction(''), 'send_group_msg');
});

await t('oneBotParams: id 转数字，字段名按 kind 二选一', () => {
  assert.deepEqual(oneBotParams('private', '42', [{ type: 'text' }]), { user_id: 42, message: [{ type: 'text' }] });
  assert.deepEqual(oneBotParams('group', '42', []), { group_id: 42, message: [] });
});

function fakeDeps(responder) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return responder(url, init);
  };
  return {
    calls,
    restore: () => { globalThis.fetch = realFetch; },
    deps: {
      cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/', accessToken: 'tk' } },
      captureSendGuard: () => () => {},
      setSendChain: () => {},
      getSendChain: () => Promise.resolve(),
      sleep: async () => {},
      randInt: () => 900,
    },
  };
}

await t('deliverOneBot: 成功时返回 body.data，URL 吞掉尾斜杠、带 Bearer', async () => {
  const f = fakeDeps(async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 7 } }) }));
  try {
    const data = await deliverOneBot(f.deps, { key: 'group:1', kind: 'group', id: '1', segments: [] });
    assert.deepEqual(data, { message_id: 7 });
    assert.equal(f.calls[0].url, 'http://127.0.0.1:3000/send_group_msg');
    assert.equal(f.calls[0].init.headers.authorization, 'Bearer tk');
  } finally { f.restore(); }
});

await t('deliverOneBot: retcode 非 0 要抛，且带上 action 与 retcode', async () => {
  const f = fakeDeps(async () => ({ ok: true, status: 200, json: async () => ({ status: 'failed', retcode: 100, wording: 'bad' }) }));
  try {
    await assert.rejects(
      () => deliverOneBot(f.deps, { key: 'private:2', kind: 'private', id: '2', segments: [] }),
      /OneBot send_private_msg 失败: bad/,
    );
  } finally { f.restore(); }
});

await t('deliverOneBot: 426 才追加提示，其它状态码不追加', async () => {
  const mk = (status) => fakeDeps(async () => ({ ok: false, status, json: async () => ({ status: 'failed', retcode: 1 }) }));
  const a = mk(426);
  try {
    await assert.rejects(
      () => deliverOneBot(a.deps, { key: 'group:1', kind: 'group', id: '1', segments: [], hintOn426: '（HINT）' }),
      /HINT/,
    );
  } finally { a.restore(); }
  const b = mk(500);
  try {
    await assert.rejects(
      () => deliverOneBot(b.deps, { key: 'group:1', kind: 'group', id: '1', segments: [], hintOn426: '（HINT）' }),
      (e) => !/HINT/.test(e.message),
    );
  } finally { b.restore(); }
});

await t('deliverOneBot: guard 在发送前被调用一次', async () => {
  let guarded = 0;
  const f = fakeDeps(async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: null }) }));
  f.deps.captureSendGuard = () => () => { guarded += 1; };
  try {
    await deliverOneBot(f.deps, { key: 'group:1', kind: 'group', id: '1', segments: [] });
    assert.equal(guarded, 1);
  } finally { f.restore(); }
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);