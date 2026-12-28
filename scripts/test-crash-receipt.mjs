#!/usr/bin/env node
/**
 * 判据：崩溃「结果未知」对账 —— 只读快照 + 判定，绝不自动重投。
 * 红线：重复回复 + 重复烧钱。本判据锁四件事：
 *   ① 正向：回执水位落后于未读水位 → 标记需人工对账（gap）
 *   ② 反向：回执追平未读 → 不标记（证明不是硬编码/恒真）
 *   ③ 边界：无回执但有未读 → 保守标记 no-receipt（不误杀、也不自动补）
 *   ④ 容错：空 conversations / 缺字段不崩，判定为空
 */
import assert from 'node:assert/strict';
import { snapshotReceipts, judgeUnknownOutcome } from './lib-crash-receipt.mjs';

const mk = (o = {}) => ({ replyReceipt: null, lastUnreadSeq: 0, unread: [], ...o });

// ① 正向：回执落后 → 需对账
{
  const social = { conversations: {
    'group:a': mk({ replyReceipt: { seq: 100, at: 1 }, lastUnreadSeq: 105 }),
  } };
  const r = judgeUnknownOutcome(social);
  assert.equal(r.flagged.length, 1, '回执落后于未读 → 标记 1 条需对账');
  assert.equal(r.flagged[0].key, 'group:a');
  assert.equal(r.flagged[0].reason, 'gap');
  assert.equal(r.flagged[0].gap, 5);
}

// ② 反向：回执追平 → 不标记（非恒真）
{
  const social = { conversations: {
    'group:a': mk({ replyReceipt: { seq: 105, at: 1 }, lastUnreadSeq: 105 }),
  } };
  assert.equal(judgeUnknownOutcome(social).flagged.length, 0, '回执追平 → 不标记');
}

// ③ 无回执但有未读 → 保守标记，且不自动补
{
  const social = { conversations: {
    'private:b': mk({ replyReceipt: null, lastUnreadSeq: 3 }),
  } };
  const r = judgeUnknownOutcome(social);
  assert.equal(r.flagged.length, 1);
  assert.equal(r.flagged[0].reason, 'no-receipt', '无回执 → 保守标记 no-receipt');
  assert.equal(r.flagged[0].autoReplay, false, '任何情况都不自动重投');
}

// ④ snapshot 结构 + 从 unread 兜底取最大 seq + 容错
{
  const social = { conversations: {
    'group:c': mk({
      replyReceipt: { seq: 10, at: 2 },
      lastUnreadSeq: undefined,
      unread: [{ seq: 9 }, { seq: 12 }, { isSelf: true, seq: 20 }],
    }),
  } };
  const s = snapshotReceipts(social, 99);
  assert.equal(s.at, 99);
  assert.equal(s.sessions[0].replySeq, 10);
  assert.equal(s.sessions[0].inboundSeq, 12, '从 unread 取非自己的最大 seq 兜底');
  assert.equal(s.sessions[0].gap, 2);
  assert.doesNotThrow(() => snapshotReceipts({}), '空对象不崩');
  assert.doesNotThrow(() => snapshotReceipts(null), 'null 不崩');
  assert.equal(judgeUnknownOutcome({}).flagged.length, 0);
}

// ⑤ 新鲜度过滤（对抗自查）：陈旧的回执滞后不是崩溃截断，不许刷假警报
{
  const now = 1_000_000_000;
  const freshIn = now - 60_000;        // 1 分钟前入站 → 鲜活
  const staleIn = now - 3_600_000;     // 1 小时前入站 → 陈旧
  const social = { conversations: {
    'group:fresh': mk({ replyReceipt: { seq: 10, at: freshIn - 1000 }, lastUnreadSeq: 12, lastIncomingAt: freshIn }),
    'group:stale': mk({ replyReceipt: { seq: 10, at: staleIn - 1000 }, lastUnreadSeq: 12, lastIncomingAt: staleIn }),
  } };
  const r = judgeUnknownOutcome(social, { at: now });
  assert.equal(r.flagged.length, 1, '只报鲜活的未知窗口');
  assert.equal(r.flagged[0].key, 'group:fresh', '陈旧滞后被新鲜度门槛排除（防狼来了）');
}

console.log('PASS crash-receipt: 5/5');
