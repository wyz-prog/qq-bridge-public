#!/usr/bin/env node
// 撤回后要真的「忘掉」：撤回归档只写归档，缓冲里不动 → 那条消息还会被当成最近上下文继续注入
// （2026-12-24 用户现场：「私聊消息删掉，两个小时还在」）
// 覆盖：
//   R1 归档里拿得到原文（found=true）
//   R2 一代缓冲 social.recentMessages 里被撤回那条被摘掉
//   R3 二代缓冲 socialV2.conversations[key].recentMessages 里也摘掉
//   R4 同会话其它消息一条不动（不能整段清空）
//   R5 缓冲里本来就没有该 id（found=false）时不炸、不误删

import { createArchiveRecallEvent } from '../src/bridge-archive-recall-event.js';

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
};

const makeFixture = () => {
  const v1 = [{ messageId: '9001', text: '这条会被撤回', sender: '她', qq: '10001', time: 1 }];
  const v2 = [{ messageId: '9001', text: '这条会被撤回', sender: '她', qq: '10001', time: 1 }];
  const social = { recentMessages: new Map([['private:10001', v1], ['group:20002', [{ messageId: '7001', text: '群里的另一条', time: 2 }]]]) };
  const socialV2 = { conversations: new Map([['private:10001', { recentMessages: v2 }]]) };
  const archived = [];
  const logs = [];
  const run = createArchiveRecallEvent({
    STATE_DIR: '/tmp/state-not-used',
    appendRecallArchive: (_dir, rec) => archived.push(rec),
    log: (m) => logs.push(String(m)),
    social,
    socialV2,
    truncateText: (t, n) => String(t).slice(0, n),
  });
  return { run, archived, logs, social, socialV2, v1, v2 };
};

// R1 + R2 + R3 + R4：一次真实撤回
{
  const f = makeFixture();
  f.run('private', { user_id: 10001, message_id: 9001, operator_id: 10001 });
  check('R1 归档拿到原文', [f.archived.length, f.archived[0]?.found, f.archived[0]?.text], [1, true, '这条会被撤回']);
  check('R2 一代缓冲里被撤回那条已摘掉', (f.social.recentMessages.get('private:10001') || []).map((m) => m.messageId), []);
  check('R3 二代缓冲里也摘掉', (f.socialV2.conversations.get('private:10001').recentMessages || []).map((m) => m.messageId), []);
  check('R4 群会话一条不动', (f.social.recentMessages.get('group:20002') || []).map((m) => m.messageId), ['7001']);

  // R4b：同会话里除被撤回那条外，其它消息必须留着（专门防「整段清空」这种粗暴改法）
  const g = makeFixture();
  g.social.recentMessages.get('private:10001').push({ messageId: '9002', text: '别把我删了', time: 3 });
  g.socialV2.conversations.get('private:10001').recentMessages.push({ messageId: '9002', text: '别把我删了', time: 3 });
  g.run('private', { user_id: 10001, message_id: 9001 });
  check('R4b 一代只摘被撤回的那条', g.social.recentMessages.get('private:10001').map((m) => m.messageId), ['9002']);
  check('R4b 二代只摘被撤回的那条', g.socialV2.conversations.get('private:10001').recentMessages.map((m) => m.messageId), ['9002']);
}

// R5：缓冲里没有这条（早就滚出去了）→ 只记事件，不炸、不误删
{
  const f = makeFixture();
  let threw = '';
  try { f.run('private', { user_id: 10001, message_id: 123456 }); } catch (e) { threw = String(e?.message || e); }
  check('R5 不抛异常', threw, '');
  check('R5 记 found=false', f.archived[0]?.found, false);
  check('R5 没误删原消息', f.social.recentMessages.get('private:10001').map((m) => m.messageId), ['9001']);
  // 二代缓冲同样要断言：R2/R3 是成对验的，R5 原来只验了一代，二代被误删也照样绿（审查 2fa273c）
  check('R5 二代也没误删原消息', f.socialV2.conversations.get('private:10001').recentMessages.map((m) => m.messageId), ['9001']);
}

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
