// 直测 bridge-reserved2-inbound.js（第 67 刀）
// 这块是入站主链路，出问题的后果是消息丢失或记账漏写，所以断言按「四条出口 + 五处副作用」逐条钉。
import assert from 'node:assert/strict';
import { createReserved2Inbound } from '../src/bridge-reserved2-inbound.js';

function makeDeps(over = {}) {
  const calls = [];
  const rec = (name) => (...args) => { calls.push({ name, args }); };
  const st = { recentMessages: [{ text: 'x' }], bootstrapSent: true, fedRedPacketIds: [] };
  const deps = {
    isDuplicateInbound: () => false,
    log: rec('log'),
    appendSocialV2Message: rec('appendSocialV2Message'),
    extractForwardIds: (m) => (Array.isArray(m) ? m.filter((x) => x?.type === 'forward') : []),
    feedSlangWindow: rec('feedSlangWindow'),
    socialV2: { paused: false },
    appendActivity: rec('appendActivity'),
    getSocialV2State: () => st,
    lastSpeakerQq: new Map(),
    updateAffinityForMessage: rec('updateAffinity'),
    updateEmotionForMessage: rec('updateEmotion'),
    recordRelationshipSignals: rec('recordRelationshipSignals'),
    absorbPendingTopic: rec('absorbPendingTopic'),
    FOOD_CFG: { enabled: true, yuanPerRedPacket: 5, dailyCapYuan: 100 },
    detectRedPacket: () => null,
    saveSocialV2State: rec('saveSocialV2State'),
    todayFeed: () => ({ yuan: 10 }),
    recordFeed: rec('recordFeed'),
    scheduleWakeV2: rec('scheduleWakeV2'),
    evaluateWakeTriggerV2: () => null,
    getCurrentMode: () => 'reserved2',
    ...over
  };
  const h = createReserved2Inbound(deps);
  return { h, calls, st, deps };
}

function baseArgs(over = {}) {
  return {
    key: 'k1',
    kind: 'group',
    event: { sender: { card: '小明' }, user_id: 12345, message_id: 'm1', message: [] },
    textContent: '你好',
    plainContent: '你好',
    quoteTargetIsSelf: false,
    isOwner: false,
    mediaList: null,
    ...over
  };
}

let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`); };

// ── 出口 1：不是 reserved2，不接管 ──
ok('非 reserved2 返回 false，且零副作用', () => {
  const { h, calls } = makeDeps({ getCurrentMode: () => 'reserved' });
  assert.equal(h(baseArgs()), false);
  assert.equal(calls.length, 0);
});

ok('currentMode 为 undefined 也返回 false', () => {
  const { h, calls } = makeDeps({ getCurrentMode: undefined });
  assert.equal(h(baseArgs()), false);
  assert.equal(calls.length, 0);
});

// ── 出口 2：重复消息，丢弃 ──
ok('重复消息 → true，只 log 不写库', () => {
  const { h, calls } = makeDeps({ isDuplicateInbound: () => true });
  assert.equal(h(baseArgs()), true);
  const names = calls.map((c) => c.name);
  assert.deepEqual(names, ['log']);
  assert.match(calls[0].args[0], /入站重复事件/);
  assert.match(calls[0].args[0], /你好/);
});

ok('isDuplicateInbound 收到 message_id ?? msg_id', () => {
  const seen = [];
  const { h } = makeDeps({ isDuplicateInbound: (k, id) => { seen.push([k, id]); return true; } });
  h(baseArgs({ event: { sender: {}, user_id: 1, msg_id: 'mid-2' } }));
  assert.deepEqual(seen, [['k1', 'mid-2']]);
});

// ── appendSocialV2Message 的参数顺序（十个参数，错一位就是数据错位）──
ok('appendSocialV2Message 十个参数顺序正确', () => {
  const { h, calls } = makeDeps();
  const ev = { sender: { nickname: '昵称兜底' }, user_id: 999, message_id: 'M9', message: [{ type: 'forward' }] };
  h(baseArgs({ event: ev, mediaList: ['img'] }));
  const c = calls.find((x) => x.name === 'appendSocialV2Message');
  assert.deepEqual(c.args, ['k1', '昵称兜底', '你好', '你好', false, false, 'M9', ['img'], 999, [{ type: 'forward' }]]);
});

ok('sender 兜底顺序：card > nickname > user_id > 对方', () => {
  const mk = (sender, uid) => {
    const { h, calls } = makeDeps();
    h(baseArgs({ event: { sender, user_id: uid, message_id: 'm' } }));
    return calls.find((x) => x.name === 'appendSocialV2Message').args[1];
  };
  assert.equal(mk({ card: 'A', nickname: 'B' }, 7), 'A');
  assert.equal(mk({ nickname: 'B' }, 7), 'B');
  assert.equal(mk({}, 7), '7');
  assert.equal(mk({}, undefined), '对方');
});

// ── feedSlangWindow 只在群聊 ──
ok('群聊才 feedSlangWindow，私聊不调', () => {
  const g = makeDeps();
  g.h(baseArgs({ kind: 'group' }));
  assert.equal(g.calls.filter((c) => c.name === 'feedSlangWindow').length, 1);
  assert.deepEqual(g.calls.find((c) => c.name === 'feedSlangWindow').args, ['k1', '小明', '你好']);

  const p = makeDeps();
  p.h(baseArgs({ kind: 'private' }));
  assert.equal(p.calls.filter((c) => c.name === 'feedSlangWindow').length, 0);
});

// ── 出口 3：AI 暂停，只入库不唤醒 ──
ok('paused → true，appendActivity 说明已暂停，且不排唤醒', () => {
  const { h, calls } = makeDeps({ socialV2: { paused: true } });
  assert.equal(h(baseArgs()), true);
  const names = calls.map((c) => c.name);
  assert.ok(names.includes('appendSocialV2Message'));
  assert.equal(names.includes('scheduleWakeV2'), false);
  assert.equal(names.includes('updateEmotion'), false);
  const act = calls.find((c) => c.name === 'appendActivity');
  assert.match(act.args[0], /已暂停/);
});

// ── 五处副作用 ──
ok('lastSpeakerQq 记成字符串形式的 user_id', () => {
  const { h, deps } = makeDeps();
  h(baseArgs({ event: { sender: {}, user_id: 7788, message_id: 'm' } }));
  assert.equal(deps.lastSpeakerQq.get('k1'), '7788');
});

ok('三处记账都用 plainContent || textContent', () => {
  const a = makeDeps();
  a.h(baseArgs({ textContent: '带引用原文', plainContent: '剥后' }));
  for (const nm of ['updateAffinity', 'updateEmotion', 'recordRelationshipSignals', 'absorbPendingTopic']) {
    assert.equal(a.calls.find((c) => c.name === nm).args[2], '剥后', nm);
  }
  // plainContent 空 → 退回 textContent
  const b = makeDeps();
  b.h(baseArgs({ textContent: '只有原文', plainContent: '' }));
  for (const nm of ['updateAffinity', 'updateEmotion', 'recordRelationshipSignals', 'absorbPendingTopic']) {
    assert.equal(b.calls.find((c) => c.name === nm).args[2], '只有原文', nm);
  }
});

ok('updateEmotionForMessage 参数顺序含 quoteTargetIsSelf 与 mediaList', () => {
  const { h, calls } = makeDeps();
  h(baseArgs({ quoteTargetIsSelf: true, mediaList: ['m.png'], event: { sender: {}, user_id: 42, message_id: 'm' } }));
  const c = calls.find((x) => x.name === 'updateEmotion');
  assert.deepEqual(c.args, ['k1', '42', '你好', false, true, ['m.png'], '42']);
});

ok('recordRelationshipSignals 第四个参数带 recentMessages', () => {
  const { h, calls } = makeDeps();
  h(baseArgs());
  const c = calls.find((x) => x.name === 'recordRelationshipSignals');
  assert.deepEqual(c.args[4], [{ text: 'x' }]);
});

ok('recentMessages 不是数组时传 null', () => {
  const { h, calls } = makeDeps({ getSocialV2State: () => ({ recentMessages: 'bad' }) });
  h(baseArgs());
  assert.equal(calls.find((x) => x.name === 'recordRelationshipSignals').args[4], null);
});

// ── 红包 = 投喂 ──
ok('非群聊不检测红包', () => {
  let hit = 0;
  const { h } = makeDeps({ detectRedPacket: () => { hit += 1; return null; } });
  h(baseArgs({ kind: 'private' }));
  assert.equal(hit, 0);
});

ok('FOOD_CFG 关闭时不检测红包', () => {
  let hit = 0;
  const { h } = makeDeps({ FOOD_CFG: { enabled: false, yuanPerRedPacket: 5, dailyCapYuan: 100 }, detectRedPacket: () => { hit += 1; return null; } });
  h(baseArgs());
  assert.equal(hit, 0);
});

ok('红包正常：记 dedupId → recordFeed → scheduleWakeV2(feed)', () => {
  const { h, calls, st } = makeDeps({
    detectRedPacket: () => ({ text: '恭喜发财' }),
    todayFeed: (() => { let v = 10; return () => ({ yuan: v += 5 }); })()
  });
  h(baseArgs());
  assert.deepEqual(st.fedRedPacketIds, ['m1']);
  assert.equal(calls.filter((c) => c.name === 'saveSocialV2State').length, 1); // 只有红包这次；bootstrap 已发过，走 else 不存盘
  const feed = calls.find((c) => c.name === 'recordFeed');
  assert.deepEqual(feed.args[0], { yuan: 5, by: '小明', source: 'redpacket', note: '恭喜发财' });
  const wakes = calls.filter((c) => c.name === 'scheduleWakeV2').map((c) => c.args[1]);
  assert.deepEqual(wakes, ['feed']);
});

ok('红包重复 dedupId 跳过，不记账', () => {
  const { h, calls, st } = makeDeps({ detectRedPacket: () => ({ text: 'x' }) });
  st.fedRedPacketIds = ['m1'];
  h(baseArgs());
  assert.equal(calls.filter((c) => c.name === 'recordFeed').length, 0);
  assert.equal(calls.filter((c) => c.name === 'scheduleWakeV2').length, 0);
  assert.match(calls.find((c) => c.name === 'log').args[0], /重复红包事件/);
});

ok('今日已达上限：仍 recordFeed 但 log 说明不加额度，唤醒照排', () => {
  const { h, calls } = makeDeps({ detectRedPacket: () => ({ text: 'x' }), todayFeed: () => ({ yuan: 100 }) });
  h(baseArgs());
  assert.match(calls.find((c) => c.name === 'log').args[0], /已达上限/);
  assert.deepEqual(calls.filter((c) => c.name === 'scheduleWakeV2').map((c) => c.args[1]), ['feed']);
});

ok('无 dedupId 时不写 fedRedPacketIds、不存盘', () => {
  const { h, calls, st } = makeDeps({ detectRedPacket: () => ({ text: 'x' }) });
  h(baseArgs({ event: { sender: {}, user_id: 1 } })); // 既无 message_id 也无 message_seq
  assert.deepEqual(st.fedRedPacketIds, []);
  assert.equal(calls.filter((c) => c.name === 'saveSocialV2State').length, 0);
});

// ── bootstrap / 唤醒 ──
ok('首次入站 → 标记 bootstrapSent 并存盘 + 排 bootstrap 唤醒', () => {
  const { h, calls, st } = makeDeps();
  st.bootstrapSent = false;
  h(baseArgs());
  assert.equal(st.bootstrapSent, true);
  assert.equal(calls.filter((c) => c.name === 'saveSocialV2State').length, 1);
  assert.deepEqual(calls.filter((c) => c.name === 'scheduleWakeV2').map((c) => c.args[1]), ['bootstrap']);
  assert.equal(calls.filter((c) => c.name === 'evaluateWakeTriggerV2').length, 0);
});

ok('非首次：走 evaluateWakeTriggerV2，有 reason 才排唤醒', () => {
  const a = makeDeps({ evaluateWakeTriggerV2: () => 'keyword' });
  a.h(baseArgs());
  assert.deepEqual(a.calls.filter((c) => c.name === 'scheduleWakeV2').map((c) => c.args[1]), ['keyword']);

  const b = makeDeps({ evaluateWakeTriggerV2: () => null });
  b.h(baseArgs());
  assert.equal(b.calls.filter((c) => c.name === 'scheduleWakeV2').length, 0);
});

ok('evaluateWakeTriggerV2 收到七个参数', () => {
  const got = [];
  const { h } = makeDeps({ evaluateWakeTriggerV2: (...a) => { got.push(a); return null; } });
  h(baseArgs({ quoteTargetIsSelf: true }));
  assert.deepEqual(got[0].slice(0, 3), ['k1', got[0][1], got[0][2]]);
  assert.equal(got[0].length, 7);
  assert.equal(got[0][3], 'group');
  assert.equal(got[0][6], true);
});

// ── 出口 4：正常收尾 ──
ok('正常路径最后一条是 appendActivity「消息已入未读」', () => {
  const { h, calls } = makeDeps();
  assert.equal(h(baseArgs()), true);
  const last = calls.at(-1);
  assert.equal(last.name, 'appendActivity');
  assert.match(last.args[0], /消息已入未读/);
});

ok('正常路径所有依赖都被调到（除 log）', () => {
  const { h, calls } = makeDeps({ detectRedPacket: () => ({ text: 'x' }), todayFeed: (() => { let v = 0; return () => ({ yuan: v += 5 }); })() });
  h(baseArgs());
  const names = new Set(calls.map((c) => c.name));
  for (const nm of ['appendSocialV2Message', 'feedSlangWindow', 'appendActivity', 'updateAffinity', 'updateEmotion', 'recordRelationshipSignals', 'absorbPendingTopic', 'recordFeed', 'scheduleWakeV2', 'saveSocialV2State']) {
    assert.ok(names.has(nm), `缺 ${nm}`);
  }
});

console.log(`\n${n} 条断言全部通过`);