// 直测「零发送」判据的依赖关系（2026-12-22 夜，现场 17:29 私聊「回了又像没回」）
// 根因：wakeTurn.sent 只有发图/表情才 +1，纯文字回复从不 +1；而回滚只看它。
// 这里锁住两件事：
//   ① rollbackReadStateIfNoReplyV2 的唯一放行条件就是 sent > 0（谁改判据，这里会红）；
//   ② sent > 0 时绝不回滚（修复后文字路径会把它置正，于是不再误撤回已读）。
import assert from 'node:assert/strict';
import { createRollbackReadStateIfNoReplyV2 } from '../src/bridge-rollback-read-state-if-no-reply-v2.js';

let n = 0;
const ok = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`); };

function mk(sentValue) {
  const st = {
    wakeTurn: { at: 1000, sent: sentValue },
    readSnapshot: { at: 1000, lastReadThroughSeq: 3494, lastUnreadSeq: 3498, unread: [
      { seq: 3495, time: 100, text: 'a' }, { seq: 3496, time: 101, text: 'b' }
    ] },
    // 已读被推到了 3498（带 bug 的行为：先清后判）
    lastReadThroughSeq: 3498,
    lastUnreadSeq: 3498,
    unread: [],
    modelSeenSeqs: new Set([3495, 3496])
  };
  const logs = [];
  const fn2 = createRollbackReadStateIfNoReplyV2({
    log: (m) => logs.push(m),
    getSocialV2State: () => st,
    saveSocialV2State: () => {}
  });
  return { st, fn: fn2, logs };
}

await ok('wakeTurn.sent = 0（旧文字路径的真实值）→ 判定零发送、回滚未读', async () => {
  const { st, fn, logs } = mk(0);
  const rolled = fn('private:1', '私聊回合看门狗');
  assert.equal(rolled, true, 'sent=0 且水位被推进时必须回滚');
  assert.equal(st.unread.length, 2, '应退回 2 条未读');
  assert.equal(st.lastReadThroughSeq, 3494, '水位应退回快照值');
  assert.ok(logs[0].includes('零发送'), '日志要说清是零发送');
});

await ok('wakeTurn.sent = 1（修复后文字发送会置正）→ 不回滚，已读保留', async () => {
  const { st, fn } = mk(1);
  const rolled = fn('private:1', '私聊回合看门狗');
  assert.equal(rolled, false, 'sent>0 时不该回滚');
  assert.equal(st.unread.length, 0, '未读不该被退回');
  assert.equal(st.lastReadThroughSeq, 3498, '水位应保持已推进');
});

await ok('水位没被推进（now <= before）→ 不回滚，与 sent 无关', async () => {
  const { st, fn } = mk(0);
  st.readSnapshot.lastReadThroughSeq = 3498; // 快照就是 3498
  const rolled = fn('private:1', '');
  assert.equal(rolled, false, '水位没动就不该回滚');
});

await ok('快照属于别的回合（at 不一致）→ 作废快照、不回滚', async () => {
  const { st, fn } = mk(0);
  st.wakeTurn.at = 2000; // 已是新一轮
  const rolled = fn('private:1', '');
  assert.equal(rolled, false, '旧快照不能拿来回滚');
  assert.equal(st.readSnapshot, undefined, '过期快照要删掉');
});

console.log(`\n${n} 条断言全部通过`);
