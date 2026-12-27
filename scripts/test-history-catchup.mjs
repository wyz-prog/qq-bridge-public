/**
 * 上线补历史消息（socialV2.history）纯逻辑回归。
 *
 * 覆盖：配置归一化、时间水位、候选过滤（水位/时间窗/重复/黑名单/未来钟漂/上限）、
 *       摘要与提示词行。
 *
 * 范围说明：本文件只测 src/history-catchup.js 的纯函数，不启动桥接、不连 QQ / DSH、
 * 不发任何消息。接线层回归（真实请求 get_group_msg_history、并入未读、标 history=true、
 * 按开关唤醒）需在 bridge.js 完成接入后追加，届时复用 scripts/audit-bridge-harness.mjs。
 *
 * 移植自 Mieksido/SurfCore v0.6.17 的 scripts/test-history-catchup.mjs（MIT），
 * 去掉其中的 harness 接线段，保留纯逻辑断言。
 *
 * 运行：node scripts/test-history-catchup.mjs
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_HISTORY_CATCHUP, HISTORY_MESSAGE_FLAG, buildHistoryCatchupLine, historyWatermark,
  normalizeHistoryConfig, selectMissedHistory, summarizeHistoryCatchup,
} from '../src/history-catchup.js';

const NOW = Date.UTC(2026, 9, 24, 2, 0, 0);

// ── 配置归一化 ────────────────────────────────────────────────────────────
assert.deepEqual(normalizeHistoryConfig(null), DEFAULT_HISTORY_CATCHUP, '缺省配置必须默认开启');
assert.equal(normalizeHistoryConfig({}).enabled, true, '没有配置时必须默认勾选打开');
assert.equal(normalizeHistoryConfig({ enabled: false }).enabled, false, '显式关闭必须保留');
assert.equal(normalizeHistoryConfig({ enabled: 'false' }).enabled, true, '非布尔值不能把默认开误关');
assert.deepEqual(
  normalizeHistoryConfig({ limit: -3, maxAgeMinutes: 999999, wake: 'no', includePrivate: 0 }),
  { enabled: true, limit: 1, maxAgeMinutes: 10080, wake: true, includePrivate: true },
  '坏值必须收敛且不改变布尔默认',
);
// 边界：limit 上限 100、maxAgeMinutes 下限 1、数组输入按空对象处理。
assert.equal(normalizeHistoryConfig({ limit: 999 }).limit, 100, 'limit 上限必须夹到 100');
assert.equal(normalizeHistoryConfig({ maxAgeMinutes: 0 }).maxAgeMinutes, 1, 'maxAgeMinutes 下限 1');
assert.deepEqual(normalizeHistoryConfig([1, 2]), DEFAULT_HISTORY_CATCHUP, '数组不是合法配置对象');

// ── 时间水位 ──────────────────────────────────────────────────────────────
const watermarkState = {
  lastIncomingAt: NOW - 60_000,
  recentMessages: [
    { time: NOW - 120_000 },
    { time: NOW - 30_000, isSelf: true },
  ],
};
assert.equal(
  historyWatermark(watermarkState, { now: NOW, maxAgeMs: 12 * 3600_000 }),
  NOW - 35_000,
  '水位应取最近消息时间并减 5 秒容差',
);
assert.equal(
  historyWatermark({ lastIncomingAt: NOW - 10 * 3600_000 }, { now: NOW, maxAgeMs: 3600_000 }),
  NOW - 3600_000,
  '超过时间窗的水位必须被 floor 截断',
);
// 边界：lastHistoryMessageTime 也参与取最大；空 state 退回 floor。
assert.equal(
  historyWatermark({ lastHistoryMessageTime: NOW - 40_000 }, { now: NOW, maxAgeMs: 3600_000 }),
  NOW - 45_000,
  'lastHistoryMessageTime 必须参与取最大',
);
assert.equal(
  historyWatermark(null, { now: NOW, maxAgeMs: 3600_000 }),
  NOW - 3600_000,
  '空 state 必须安全退回时间窗底部',
);

// ── 候选过滤 ──────────────────────────────────────────────────────────────
const candidates = [
  { messageId: 'a1', time: NOW - 20 * 60_000, userId: '2001', isSelf: false },
  { messageId: 'a2', time: NOW - 10 * 60_000, userId: '2002', isSelf: true },
  { messageId: 'a3', time: NOW - 5 * 60_000, userId: '2003', isSelf: false },
  { messageId: 'old', time: NOW - 3 * 3600_000, userId: '2001', isSelf: false },
  { messageId: 'blocked', time: NOW - 2 * 60_000, userId: '9999', isSelf: false },
  { messageId: 'a1', time: NOW - 20 * 60_000, userId: '2001', isSelf: false },
  { messageId: '', time: NOW - 60_000, userId: '2001', isSelf: false },
  { messageId: 'future', time: NOW + 10 * 60_000, userId: '2001', isSelf: false },
];
const picked = selectMissedHistory(candidates, {
  watermark: NOW - 30 * 60_000,
  now: NOW,
  maxAgeMs: 12 * 3600_000,
  limit: 30,
  existingIds: ['a1'],
  blockedUsers: ['9999'],
});
// 2026-11-19 政策变更：她自己的回显（isSelf 且非主人手动）不再补回，a2 被拦。
assert.deepEqual(picked.map((m) => m.messageId), ['a3'], '只保留水位后、未见过、非黑名单、非未来消息（自己的回显不补）');

const capped = selectMissedHistory(
  Array.from({ length: 40 }, (_, index) => ({
    messageId: `m${index}`, time: NOW - (40 - index) * 60_000, userId: '2001', isSelf: false,
  })),
  { watermark: NOW - 24 * 3600_000, now: NOW, maxAgeMs: 24 * 3600_000, limit: 5 },
);
assert.deepEqual(capped.map((m) => m.messageId), ['m35', 'm36', 'm37', 'm38', 'm39'], '超限时保留最新 N 条且按时间升序');

// 2026-11-19 新增：历史回显去重（她刚发的话被 QQ 历史再回一遍 → 上下文出现两条）
const echoNow = NOW;
const echoCandidates = [
  { messageId: 'e1', time: echoNow - 5_000, userId: '3930926541', isSelf: true, plain: '我刚看到那张图了，真的。' },
  { messageId: 'e0', time: echoNow - 4_500, userId: '2001', isSelf: false, plain: '这是群友的一句' },
  { messageId: 'e2', time: echoNow - 4_000, userId: '<qq-id>', isSelf: false, plain: '嗯嗯，我也觉得' },
  // 主人用小吉的号手动打的：isSelf + byHuman，必须保留
  { messageId: 'eh', time: echoNow - 3_000, userId: '3930926541', isSelf: true, byHuman: true, plain: '这句是老大借她号打的' },
];
const echoPicked = selectMissedHistory(echoCandidates, {
  watermark: echoNow - 10 * 60_000,
  now: echoNow,
  maxAgeMs: 3600_000,
  limit: 30,
  recentSnippets: [{ text: '我刚看到那张图了，真的。', time: echoNow - 6_000 }],
});
assert.deepEqual(echoPicked.map((m) => m.messageId), ['e0', 'e2', 'eh'], '同文本在 ±2 分钟内已存在 → 历史补回丢弃；自己的回显整体不补，主人手动的保留');
const echoKept = selectMissedHistory(echoCandidates, {
  watermark: echoNow - 10 * 60_000,
  now: echoNow,
  maxAgeMs: 3600_000,
  limit: 30,
  recentSnippets: [{ text: '毫不相干的一句', time: echoNow - 6_000 }],
});
assert.deepEqual(echoKept.map((m) => m.messageId), ['e0', 'e2', 'eh'], '文本不同 → 对方消息照常补回，不误杀；自己的回显仍不补');
// 媒体回显（她发图，历史里只有「[图片]」）文本对不上，靠这条规则拦
assert.equal(
  selectMissedHistory(
    [{ messageId: 'img1', time: NOW - 5_000, userId: '3930926541', isSelf: true, plain: '[图片]' }],
    { watermark: NOW - 600_000, now: NOW, maxAgeMs: 3600_000 },
  ).length,
  0,
  '自己发的图被历史回显时不得补回',
);

// 边界：非法输入不得抛错；existingIds 传 Set 也要认。
assert.deepEqual(selectMissedHistory(null), [], '候选为空必须返回空数组');
assert.deepEqual(selectMissedHistory([null, 'x', 42]), [], '脏候选必须被跳过');
assert.equal(
  selectMissedHistory([{ messageId: 's1', time: NOW - 60_000 }], {
    watermark: 0, now: NOW, maxAgeMs: 3600_000, existingIds: new Set(['s1']),
  }).length,
  0,
  'existingIds 传 Set 必须生效',
);
// 未来消息容差边界：默认容忍 2 分钟，+90 秒放行、+10 分钟拒绝。
assert.equal(
  selectMissedHistory([{ messageId: 'f1', time: NOW + 90_000 }], { watermark: 0, now: NOW, maxAgeMs: 3600_000 }).length,
  1,
  '2 分钟内的时钟漂移必须放行',
);
assert.equal(
  selectMissedHistory([{ messageId: 'f2', time: NOW + 10 * 60_000 }], { watermark: 0, now: NOW, maxAgeMs: 3600_000 }).length,
  0,
  '超过未来容差必须拒绝',
);

// ── 摘要与提示词行 ────────────────────────────────────────────────────────
// 自己的回显不再补回，picked 里只剩 a3（对方消息），所以 self=0。
assert.deepEqual(summarizeHistoryCatchup(picked), { incoming: 1, self: 0, total: 1 });
assert.deepEqual(summarizeHistoryCatchup(null), { incoming: 0, self: 0, total: 0 }, '空输入必须归零');
assert.match(buildHistoryCatchupLine({ incoming: 2, self: 1 }), /2 条群友\/好友消息/);
assert.match(buildHistoryCatchupLine({ incoming: 2, self: 1 }), /1 条你自己以前发过的消息/);
assert.equal(buildHistoryCatchupLine({ incoming: 0, self: 0 }), '', '没补到消息时必须返回空串');
assert.equal(buildHistoryCatchupLine(null), '', '空摘要必须返回空串');

// 模型据此区分「补看的历史」与「刚发生的新消息」，字段名不可随意改。
assert.equal(HISTORY_MESSAGE_FLAG, 'history');

console.log('✓ history-catchup 纯逻辑回归通过（配置/水位/过滤/摘要 4 组，共 25 条断言）');
