// 直测 bridge-socialv2-state-serialize.js（第 72 刀）
// 核心是**加载/保存对称性**：加载能读回的字段，保存必须写出去。
// 这条一旦破了，数据会静默丢——不报错、不崩，只是某天发现她失忆了。
import assert from 'node:assert/strict';
import { createConversationStateSerializer } from '../src/bridge-socialv2-state-serialize.js';
import { createConversationStateBuilder } from '../src/bridge-socialv2-state-shape.js';

const serialize = createConversationStateSerializer();
const build = createConversationStateBuilder({
  defaultWakeConfigV2: () => ({ enabled: true, triggers: { keyword: true } }),
  pickWakeTriggersV2: (raw, def) => {
    const out = { ...def };
    for (const k of Object.keys(def)) if (k in raw) out[k] = raw[k] === true;
    return out;
  },
  normalizeImpressionMap: (m) => ({ map: m && typeof m === 'object' ? m : {}, migrated: 0 }),
  FOOD_CFG: { begLicenseTtlMs: 3600000, feedLicenseTtlMs: 1800000 },
  log: () => {}
});

function fullState(over = {}) {
  return {
    wakeConfig: { enabled: true, triggers: { keyword: true } },
    recentMessages: [{ text: 'a' }],
    unread: [{ text: 'b' }],
    lastWakeReason: 'r',
    lastAiReplyAt: 1,
    lastActionAt: 2,
    agentToken: 'tok',
    bootstrapSent: true,
    wakeTimes: [1],
    sendTimes: [2],
    stickerCollectTimes: [3],
    lastIncomingAt: 4,
    mute: { until: 9, scope: 'group', groupName: 'G', checkedAt: 8 },
    preSleepWaitSatisfiedAt: 5,
    preSleepWaitObservedAt: 6,
    preSleepWaitAccumMs: 7,
    lastUnreadSeq: 10,
    lastReadThroughSeq: 9,
    modelSeenSeqs: new Set([1, 2]),
    wakeTurn: { at: 1, reason: 'x', hadUnread: true, sent: 1, incoming: 2, gateWarned: false },
    begTimes: [100],
    begLicense: { at: 1, used: 1, ttlMs: 3600000, consumedAt: 0, logged: false },
    feedLicense: { at: 2, used: 0, ttlMs: 1800000, consumedAt: 0 },
    fedRedPacketIds: ['p1'],
    activeTopics: ['t'],
    pendingThoughts: ['pt'],
    memberImpressions: { u1: { text: 'nice' } },
    profile: { name: '小明' },
    carryOver: { at: 1, count: 1, text: 'ct', scope: 'group', injected: 0 },
    stableInject: { hash: 'h', round: 2, dirty: false },
    injectMemo: { seen: ['s'], round: 1, summarySig: 'a', ourSig: 'b', dirty: false, at: 3 },
    presetBootAt: 11,
    intimacyState: { score: 50, target: 60, at: 1 },
    lastProactiveAt: 12,
    proactiveUnanswered: 2,
    proactiveAwaitingSince: 13,
    lastVisionWokeAt: 14,
    studyCount: 3,
    studyDay: '2026-12-15',
    recentSelfSent: [{ text: 'i said', time: 5 }],
    replyReceipt: { seq: 100, at: 6 },
    // 以下是不该落盘的运行时字段
    pendingWakeTimer: 1,
    sleepTimer: 2,
    replyCheckTimer: 3,
    proactiveTimer: 4,
    ...over
  };
}

let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`); };

// ── 核心：对称性 ──
ok('加载侧产出的每个字段，保存侧都写出去了（无静默丢失）', () => {
  const st = build({}, 'tok');
  const saved = serialize(st, []);
  const loadKeys = Object.keys(st).filter((k) => !['pendingWakeTimer', 'sleepTimer', 'replyCheckTimer', 'proactiveTimer'].includes(k));
  const missing = loadKeys.filter((k) => !(k in saved));
  assert.deepEqual(missing, [], `保存侧漏了：${missing.join(',')}`);
});

ok('保存后重加载：关键账本字段值不变（往返无损）', () => {
  const st1 = fullState();
  const saved = serialize(st1, ['f1', 'f2']);
  const st2 = build(saved, 'tok');
  for (const k of ['carryOver', 'stableInject', 'injectMemo', 'intimacyState', 'replyReceipt', 'wakeTurn', 'mute', 'begLicense', 'feedLicense', 'profile', 'memberImpressions', 'lastVisionWokeAt', 'studyCount', 'studyDay', 'proactiveUnanswered', 'lastProactiveAt', 'presetBootAt']) {
    assert.deepEqual(st2[k], st1[k], `字段 ${k} 往返后变了`);
  }
});

ok('modelSeenSeqs 往返后仍是 Set 且内容一致', () => {
  const saved = serialize(fullState(), []);
  assert.ok(Array.isArray(saved.modelSeenSeqs));
  const st2 = build(saved, 'tok');
  assert.ok(st2.modelSeenSeqs instanceof Set);
  assert.deepEqual([...st2.modelSeenSeqs], [1, 2]);
});

ok('recentSelfSent 往返后内容一致', () => {
  const st1 = fullState();
  const st2 = build(serialize(st1, []), 'tok');
  assert.deepEqual(st2.recentSelfSent, st1.recentSelfSent);
});

// ── 不该落盘的 ──
ok('四个定时器句柄不进磁盘', () => {
  const saved = serialize(fullState(), []);
  for (const k of ['pendingWakeTimer', 'sleepTimer', 'replyCheckTimer', 'proactiveTimer']) {
    assert.equal(k in saved, false, `${k} 不该落盘`);
  }
});

// ── 各字段的截断上限 ──
ok('recentMessages 留最近 200、unread 留 100', () => {
  const st = fullState({ recentMessages: Array.from({ length: 300 }, (_, i) => i), unread: Array.from({ length: 150 }, (_, i) => i) });
  const s = serialize(st, []);
  assert.equal(s.recentMessages.length, 200);
  assert.equal(s.recentMessages.at(-1), 299);
  assert.equal(s.unread.length, 100);
});

ok('wakeTimes 200 / sendTimes 500 / stickerCollectTimes 500', () => {
  const st = fullState({
    wakeTimes: Array.from({ length: 300 }, () => 1),
    sendTimes: Array.from({ length: 600 }, () => 1),
    stickerCollectTimes: Array.from({ length: 600 }, () => 1)
  });
  const s = serialize(st, []);
  assert.equal(s.wakeTimes.length, 200);
  assert.equal(s.sendTimes.length, 500);
  assert.equal(s.stickerCollectTimes.length, 500);
});

ok('begTimes 30 / fedRedPacketIds 100 / activeTopics 50 / pendingThoughts 50', () => {
  const st = fullState({
    begTimes: Array.from({ length: 50 }, () => 1),
    fedRedPacketIds: Array.from({ length: 150 }, () => 'x'),
    activeTopics: Array.from({ length: 80 }, () => 'x'),
    pendingThoughts: Array.from({ length: 80 }, () => 'x')
  });
  const s = serialize(st, []);
  assert.equal(s.begTimes.length, 30);
  assert.equal(s.fedRedPacketIds.length, 100);
  assert.equal(s.activeTopics.length, 50);
  assert.equal(s.pendingThoughts.length, 50);
});

ok('seenForwardIds 最多 1000', () => {
  const ids = Array.from({ length: 1500 }, (_, i) => `f${i}`);
  const s = serialize(fullState(), ids);
  assert.equal(s.seenForwardIds.length, 1000);
});

ok('seenForwardIds 传 null 也不崩，给空数组', () => {
  assert.deepEqual(serialize(fullState(), null).seenForwardIds, []);
  assert.deepEqual(serialize(fullState(), undefined).seenForwardIds, []);
});

ok('recentSelfSent 保存时再过滤一次空 text 并截 200', () => {
  const st = fullState({ recentSelfSent: [{ text: '  ' }, { text: 'x'.repeat(300) }, null] });
  const s = serialize(st, []);
  assert.equal(s.recentSelfSent.length, 1);
  assert.equal(s.recentSelfSent[0].text.length, 200);
});

// ── 空/坏状态兜底 ──
ok('对象类字段非对象时写 null 或 {}', () => {
  const st = fullState({ mute: 'bad', carryOver: 'bad', stableInject: 'bad', injectMemo: 'bad', intimacyState: 'bad', replyReceipt: 'bad', wakeTurn: 'bad', profile: 'bad', memberImpressions: 'bad', begLicense: 'bad', feedLicense: 'bad' });
  const s = serialize(st, []);
  assert.equal(s.mute, null);
  assert.equal(s.carryOver, null);
  assert.equal(s.stableInject, null);
  assert.equal(s.injectMemo, null);
  assert.equal(s.intimacyState, null);
  assert.equal(s.replyReceipt, null);
  assert.equal(s.wakeTurn, null);
  assert.equal(s.begLicense, null);
  assert.equal(s.feedLicense, null);
  assert.deepEqual(s.profile, {});
  assert.deepEqual(s.memberImpressions, {});
});

ok('modelSeenSeqs 不是 Set 时写空数组', () => {
  assert.deepEqual(serialize(fullState({ modelSeenSeqs: [1, 2] }), []).modelSeenSeqs, []);
});

ok('数组类字段非数组时写空数组', () => {
  const st = fullState({ begTimes: 'x', fedRedPacketIds: 'x', activeTopics: 'x', pendingThoughts: 'x', stickerCollectTimes: 'x', recentSelfSent: 'x' });
  const s = serialize(st, []);
  assert.deepEqual(s.begTimes, []);
  assert.deepEqual(s.fedRedPacketIds, []);
  assert.deepEqual(s.activeTopics, []);
  assert.deepEqual(s.pendingThoughts, []);
  assert.deepEqual(s.stickerCollectTimes, []);
  assert.deepEqual(s.recentSelfSent, []);
});

ok('数字类字段 0/NaN 兜底成 0', () => {
  const st = fullState({ lastIncomingAt: NaN, presetBootAt: 'x', proactiveUnanswered: NaN, studyCount: undefined, lastVisionWokeAt: null });
  const s = serialize(st, []);
  assert.equal(s.lastIncomingAt, 0);
  assert.equal(s.presetBootAt, 0);
  assert.equal(s.proactiveUnanswered, 0);
  assert.equal(s.studyCount, 0);
  assert.equal(s.lastVisionWokeAt, 0);
});

ok('replyReceipt 只保留 seq 和 at 两个键', () => {
  const s = serialize(fullState({ replyReceipt: { seq: 5, at: 6, 脏键: 'x' } }), []);
  assert.deepEqual(Object.keys(s.replyReceipt).sort(), ['at', 'seq']);
});

ok('wakeConfig 原样写出（过滤在加载侧做）', () => {
  const wc = { enabled: false, triggers: { keyword: false } };
  assert.deepEqual(serialize(fullState({ wakeConfig: wc }), []).wakeConfig, wc);
});

ok('连调两次结果一致（无内部状态残留）', () => {
  const st = fullState();
  assert.deepEqual(serialize(st, ['a']), serialize(st, ['a']));
});

// 2026-12-27：撤回/表情额度账本（12-24 加的字段）原来只有「不在 state 里」那条路径跑过，
// map((n) => Number(n) || 0) 这个回调从没执行 —— 等于「限额落盘」这段没人验。补上。
ok('recallTimes 留最近 100、reactTimes 留最近 200，且逐项转成数字', () => {
  const st = fullState({
    recallTimes: [...Array.from({ length: 150 }, () => '7'), 'x'],
    reactTimes: Array.from({ length: 300 }, (_, i) => String(i))
  });
  const s = serialize(st, []);
  assert.equal(s.recallTimes.length, 100);
  assert.equal(s.recallTimes[0], 7, '字符串时间戳要转成数字');
  assert.equal(s.recallTimes.at(-1), 0, '转不动的写 0，不能留 NaN');
  assert.equal(s.reactTimes.length, 200);
  assert.equal(s.reactTimes[0], 100, '截断取的是最后 200 个');
  assert.equal(s.reactTimes.at(-1), 299);
});

ok('recallTimes / reactTimes 非数组时写空数组', () => {
  const s = serialize(fullState({ recallTimes: 'x', reactTimes: null }), []);
  assert.deepEqual(s.recallTimes, []);
  assert.deepEqual(s.reactTimes, []);
});

console.log(`\n${n} 条断言全部通过`);