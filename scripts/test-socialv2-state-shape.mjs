// 直测 bridge-socialv2-state-shape.js（第 71 刀）
// 这块是「脏数据防线」，所以测试重点全在「给它坏数据，它不许崩、不许放脏东西进去」。
import assert from 'node:assert/strict';
import { createConversationStateBuilder } from '../src/bridge-socialv2-state-shape.js';

function makeDeps(over = {}) {
  const logs = [];
  const deps = {
    defaultWakeConfigV2: () => ({ enabled: true, minGapMs: 60000, triggers: { keyword: true, random: false } }),
    pickWakeTriggersV2: (raw, def) => {
      const out = { ...def };
      for (const k of Object.keys(def)) if (k in raw) out[k] = raw[k] === true;
      return out;
    },
    normalizeImpressionMap: (m) => ({ map: m && typeof m === 'object' ? m : {}, migrated: 0 }),
    FOOD_CFG: { begLicenseTtlMs: 3600000, feedLicenseTtlMs: 1800000 },
    log: (...a) => { logs.push(a.join(' ')); },
    ...over
  };
  const build = createConversationStateBuilder(deps);
  return { build, logs, deps };
}

let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`); };

// ── 空/坏输入 ──
ok('val 为空对象 → 全字段有默认值，不崩', () => {
  const { build } = makeDeps();
  const st = build({}, 'tok');
  assert.equal(st.agentToken, 'tok');
  assert.deepEqual(st.recentMessages, []);
  assert.deepEqual(st.unread, []);
  assert.equal(st.bootstrapSent, false);
  assert.equal(st.replyReceipt, null);
  assert.equal(st.mute, null);
  assert.equal(st.wakeTurn, null);
  assert.equal(st.begLicense, null);
  assert.equal(st.feedLicense, null);
  assert.equal(st.stableInject, null);
  assert.equal(st.injectMemo, null);
  assert.equal(st.intimacyState, null);
  assert.ok(st.modelSeenSeqs instanceof Set);
  assert.equal(st.modelSeenSeqs.size, 0);
});

ok('定时器字段全部为 null（不能从磁盘读回来）', () => {
  const { build } = makeDeps();
  const st = build({ pendingWakeTimer: 123, sleepTimer: 456, replyCheckTimer: 789, proactiveTimer: 1 }, 't');
  assert.equal(st.pendingWakeTimer, null);
  assert.equal(st.sleepTimer, null);
  assert.equal(st.replyCheckTimer, null);
  assert.equal(st.proactiveTimer, null);
});

// ── wakeConfig ──
ok('wakeConfig 用默认值打底，triggers 按已知键过滤', () => {
  const { build } = makeDeps();
  const st = build({ wakeConfig: { minGapMs: 5000, triggers: { keyword: false, 未知键: true } } }, 't');
  assert.equal(st.wakeConfig.enabled, true);
  assert.equal(st.wakeConfig.minGapMs, 5000);
  assert.equal(st.wakeConfig.triggers.keyword, false);
  assert.equal(st.wakeConfig.triggers.random, false);
  assert.equal('未知键' in st.wakeConfig.triggers, false);
});

// ── recentSelfSent ──
ok('recentSelfSent 只留最近 20 条、每条 text 截 200', () => {
  const { build } = makeDeps();
  const arr = Array.from({ length: 30 }, (_, i) => ({ text: 'x'.repeat(300) + i, time: i }));
  const st = build({ recentSelfSent: arr }, 't');
  assert.equal(st.recentSelfSent.length, 20);
  assert.equal(st.recentSelfSent.at(-1).text.length, 200);
});

ok('recentSelfSent 过滤空 text', () => {
  const { build } = makeDeps();
  const st = build({ recentSelfSent: [{ text: '  ' }, { text: 'ok' }, null] }, 't');
  assert.deepEqual(st.recentSelfSent, [{ text: 'ok', time: 0 }]);
});

// ── lastReadThroughSeq 的夹取 ──
ok('lastReadThroughSeq 不能超过 lastUnreadSeq', () => {
  const { build } = makeDeps();
  assert.equal(build({ lastReadThroughSeq: 100, lastUnreadSeq: 50 }, 't').lastReadThroughSeq, 50);
  assert.equal(build({ lastReadThroughSeq: 30, lastUnreadSeq: 50 }, 't').lastReadThroughSeq, 30);
});

ok('lastReadThroughSeq 负数或非整数 → 0', () => {
  const { build } = makeDeps();
  assert.equal(build({ lastReadThroughSeq: -5 }, 't').lastReadThroughSeq, 0);
  assert.equal(build({ lastReadThroughSeq: 1.5 }, 't').lastReadThroughSeq, 0);
  assert.equal(build({ lastReadThroughSeq: 'abc' }, 't').lastReadThroughSeq, 0);
});

// ── mute ──
ok('mute 形状不对当 null，形状对就规整', () => {
  const { build } = makeDeps();
  assert.equal(build({ mute: {} }, 't').mute, null);
  assert.equal(build({ mute: 'bad' }, 't').mute, null);
  const st = build({ mute: { until: 99, scope: 'group', groupName: 'G', checkedAt: 123 } }, 't');
  assert.deepEqual(st.mute, { until: 99, scope: 'group', groupName: 'G', checkedAt: 123 });
});

// ── wakeTurn ──
ok('wakeTurn 只认 at 为有限数，其余当 null', () => {
  const { build } = makeDeps();
  assert.equal(build({ wakeTurn: { at: 'x' } }, 't').wakeTurn, null);
  const st = build({ wakeTurn: { at: 1000, reason: 'r', hadUnread: true, sent: 3.7, incoming: -2, gateWarned: true } }, 't');
  assert.deepEqual(st.wakeTurn, { at: 1000, reason: 'r', hadUnread: true, sent: 4, incoming: 0, gateWarned: true });
});

// ── modelSeenSeqs ──
ok('modelSeenSeqs 只留正安全整数，且是 Set', () => {
  const { build } = makeDeps();
  const st = build({ modelSeenSeqs: [1, 2, -3, 0, 1.5, 'x', 999999999999999999999] }, 't');
  assert.ok(st.modelSeenSeqs instanceof Set);
  assert.deepEqual([...st.modelSeenSeqs], [1, 2]);
});

// ── 讨饭/道谢许可 ──
ok('begTimes 只留正数、最多 30 条', () => {
  const { build } = makeDeps();
  const arr = Array.from({ length: 40 }, (_, i) => i + 1);
  const st = build({ begTimes: [...arr, -1, 0, 'x'] }, 't');
  assert.equal(st.begTimes.length, 30);
  assert.equal(st.begTimes.at(-1), 40);
});

ok('begLicense 缺 ttl 时用 FOOD_CFG 默认值', () => {
  const { build } = makeDeps();
  const st = build({ begLicense: { at: 100 } }, 't');
  assert.equal(st.begLicense.ttlMs, 3600000);
  assert.equal(st.begLicense.used, 0);
  assert.equal(st.begLicense.logged, false);
});

ok('begLicense ttl 低于 1000 被抬到 1000（防 0 秒许可）', () => {
  const { build } = makeDeps();
  assert.equal(build({ begLicense: { at: 1, ttlMs: 0 } }, 't').begLicense.ttlMs, 3600000);
  assert.equal(build({ begLicense: { at: 1, ttlMs: 500 } }, 't').begLicense.ttlMs, 1000);
});

ok('feedLicense 用自己那套 TTL 默认值', () => {
  const { build } = makeDeps();
  assert.equal(build({ feedLicense: { at: 1 } }, 't').feedLicense.ttlMs, 1800000);
});

// ── fedRedPacketIds ──
ok('fedRedPacketIds 转字符串、去空、最多 100', () => {
  const { build } = makeDeps();
  const arr = Array.from({ length: 120 }, (_, i) => i + 1);
  const st = build({ fedRedPacketIds: [...arr, null, ''] }, 't');
  assert.equal(st.fedRedPacketIds.length, 100);
  assert.equal(typeof st.fedRedPacketIds[0], 'string');
});

// ── memberImpressions ──
ok('印象迁移有变化时写一条日志', () => {
  const { build, logs } = makeDeps({ normalizeImpressionMap: () => ({ map: {}, migrated: 3 }) });
  build({}, 't');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /迁移 3 条旧格式/);
});

ok('印象没迁移就不打日志', () => {
  const { build, logs } = makeDeps();
  build({}, 't');
  assert.equal(logs.length, 0);
});

// ── profile 白名单 ──
ok('profile 只留四个字符串字段 + 三个数组字段 + updatedAt', () => {
  const { build } = makeDeps();
  const st = build({
    profile: {
      name: '  小明  ', birthday: '01-01', address: '济南',
      likes: ['猫', '', '  狗  ', 123], dislikes: ['吵'], facts: [],
      updatedAt: '1700000000000', 恶意键: 'x'
    }
  }, 't');
  assert.equal(st.profile.name, '小明');
  assert.deepEqual(st.profile.likes, ['猫', '狗']);
  assert.equal(st.profile.updatedAt, 1700000000000);
  assert.equal('恶意键' in st.profile, false);
});

ok('profile 是数组或字符串 → 当空对象', () => {
  const { build } = makeDeps();
  assert.deepEqual(build({ profile: [1, 2] }, 't').profile, {});
  assert.deepEqual(build({ profile: 'bad' }, 't').profile, {});
});

ok('profile 字符串字段超 200 字被截断', () => {
  const { build } = makeDeps();
  const st = build({ profile: { name: 'x'.repeat(500) } }, 't');
  assert.equal(st.profile.name.length, 200);
});

// ── carryOver ──
ok('carryOver 缺 text 当 null；scope 只认 private', () => {
  const { build } = makeDeps();
  assert.equal(build({ carryOver: { at: 1 } }, 't').carryOver, null);
  const st = build({ carryOver: { text: 't', scope: 'private' } }, 't');
  assert.equal(st.carryOver.scope, 'private');
  const g = build({ carryOver: { text: 't', scope: 'weird' } }, 't');
  assert.equal(g.carryOver.scope, 'group');
});

ok('carryOver text 截 8000', () => {
  const { build } = makeDeps();
  assert.equal(build({ carryOver: { text: 'y'.repeat(9000) } }, 't').carryOver.text.length, 8000);
});

// ── stableInject / injectMemo ──
ok('stableInject 缺 hash 当 null，有就规整', () => {
  const { build } = makeDeps();
  assert.equal(build({ stableInject: { round: 2 } }, 't').stableInject, null);
  const st = build({ stableInject: { hash: 'h', round: 2, dirty: true } }, 't');
  assert.deepEqual(st.stableInject, { hash: 'h', round: 2, dirty: true });
});

ok('injectMemo seen 截 120 字、最多 240 条', () => {
  const { build } = makeDeps();
  const seen = Array.from({ length: 300 }, () => 'z'.repeat(200));
  const st = build({ injectMemo: { seen } }, 't');
  assert.equal(st.injectMemo.seen.length, 240);
  assert.equal(st.injectMemo.seen[0].length, 120);
});

// ── intimacyState ──
ok('intimacyState 分数夹在 0~100 且保留一位小数', () => {
  const { build } = makeDeps();
  const st = build({ intimacyState: { score: 150, target: -20, at: 5 } }, 't');
  assert.equal(st.intimacyState.score, 100);
  assert.equal(st.intimacyState.target, 0);
});

ok('intimacyState 无 score 当 null；无 target 就用 score', () => {
  const { build } = makeDeps();
  assert.equal(build({ intimacyState: {} }, 't').intimacyState, null);
  assert.equal(build({ intimacyState: { score: 50.55 } }, 't').intimacyState.target, 50.6);
});

// ── proactiveUnanswered ──
ok('proactiveUnanswered 夹在 0~10', () => {
  const { build } = makeDeps();
  assert.equal(build({ proactiveUnanswered: 99 }, 't').proactiveUnanswered, 10);
  assert.equal(build({ proactiveUnanswered: -5 }, 't').proactiveUnanswered, 0);
});

// ── 大杂烩：全是垃圾也不崩 ──
ok('整份垃圾数据 → 正常产出状态，不抛', () => {
  const { build } = makeDeps();
  const st = build({
    wakeConfig: 'x', recentMessages: 'x', unread: 5, lastWakeReason: {}, lastAiReplyAt: 'x',
    bootstrapSent: 'yes', wakeTimes: {}, recentSelfSent: 'x', replyReceipt: [], mute: 1,
    lastReadThroughSeq: {}, wakeTurn: [], modelSeenSeqs: {}, begTimes: 'x', begLicense: 'x',
    feedLicense: 3, fedRedPacketIds: {}, activeTopics: 1, pendingThoughts: 'x',
    memberImpressions: 'x', profile: 7, carryOver: 'x', stableInject: [], injectMemo: 'x',
    intimacyState: 'x', proactiveUnanswered: {}, studyDay: 42
  }, 'tok');
  assert.equal(st.agentToken, 'tok');
  assert.equal(st.lastWakeReason, '[object Object]'); // String({} ?? '') 的真实结果，原文如此
  assert.equal(st.studyDay, '42'); // String(42 || '') → '42'，原样保留
  assert.equal(st.bootstrapSent, true); // !!'yes' 是真值，原文就是 !! 强转
});

// ── 撤回/表情额度账本（2026-12-26）：只留最近 100/200 个，脏值补 0 ──
ok('recallTimes 只留最近 100 个，且逐个转成数字', () => {
  const { build } = makeDeps();
  const raw = Array.from({ length: 300 }, (_, i) => i + 1);
  raw[297] = 'x'; // 脏值补 0
  const st = build({ recallTimes: raw }, 'tok');
  assert.equal(st.recallTimes.length, 100, '超过 100 个要截断');
  assert.equal(st.recallTimes[0], 201, '留下的是最近 100 个（201 起）');
  assert.equal(st.recallTimes[97], 0, '脏值补 0');
  assert.equal(st.recallTimes[99], 300);
});
ok('reactTimes 只留最近 200 个', () => {
  const { build } = makeDeps();
  const st = build({ reactTimes: Array.from({ length: 260 }, (_, i) => i + 1) }, 'tok');
  assert.equal(st.reactTimes.length, 200);
  assert.equal(st.reactTimes[0], 61);
  assert.equal(st.reactTimes[199], 260);
});

console.log(`\n${n} 条断言全部通过`);