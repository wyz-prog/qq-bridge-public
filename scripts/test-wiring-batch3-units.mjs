// 第三批搬运工厂直测：archive-recall-event / smooth-intimacy-v2 / poll-snowluma-status / release-tier-quarantine。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArchiveRecallEvent } from '../src/bridge-archive-recall-event.js';
import { createSmoothIntimacyV2 } from '../src/bridge-smooth-intimacy-v2.js';
import { createPollSnowlumaStatus } from '../src/bridge-poll-snowluma-status.js';
import { createReleaseTierQuarantine } from '../src/bridge-release-tier-quarantine.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

test('archiveRecallEvent：v1/v2 缓冲都查，命中有原文，没命中只记事件', () => {
  const logs = mkLog();
  const archived = [];
  const social = { recentMessages: new Map([['group:1', [{ messageId: 11, sender: 'a', qq: '1001', text: '被撤回的话', time: 123 }]]]) };
  const socialV2 = { conversations: new Map([['private:2', { recentMessages: [{ messageId: 'm2', sender: 'b', text: '私聊原文' }] }]]) };
  const f = createArchiveRecallEvent({
    appendRecallArchive: (dir, rec) => archived.push([dir, rec]),
    log: logs, social, socialV2, truncateText: (t, n) => t.slice(0, n), STATE_DIR: 'D:/state',
  });
  f('group', {});
  assert.equal(archived.length, 0, '没有 chatId 直接返回');
  f('group', { group_id: 1, message_id: 11, operator_id: 9 });
  assert.equal(archived[0][0], 'D:/state');
  assert.equal(archived[0][1].key, 'group:1');
  assert.equal(archived[0][1].found, true);
  assert.equal(archived[0][1].text, '被撤回的话');
  assert.equal(archived[0][1].sender, 'a');
  assert.equal(archived[0][1].senderQq, '1001');
  assert.equal(archived[0][1].operatorId, '9');
  assert.ok(logs.lines.some((l) => l.includes('被撤回的话')));
  // 二代会话缓冲
  f('private', { user_id: 2, message_id: 'm2' });
  assert.equal(archived[1][1].key, 'private:2');
  assert.equal(archived[1][1].text, '私聊原文');
  // 缓冲里没有 → found 为 false，日志说明只记事件
  f('group', { group_id: 1, message_id: 999 });
  assert.equal(archived[2][1].found, false);
  assert.equal(archived[2][1].text, '');
  assert.ok(logs.lines.some((l) => l.includes('缓冲里没有原文')));
});

test('smoothIntimacyV2：首帧直接落地，之后按时间步长收敛且有上下限，跨档触发情绪与里程碑', () => {
  const logs = mkLog();
  const changes = [];
  const moods = [];
  const thoughts = [];
  const mk = (over = {}) => createSmoothIntimacyV2({
    resolveEmotionConfig: () => ({ enabled: true, outreach: { tickCap: 80 } }),
    resolveIntimacyEmotionConfig: () => ({ enabled: true }),
    applyIntimacyMood: () => ({ from: '熟', to: '亲近', deltas: { joy: 2 } }),
    log: logs, milestoneFor: () => null,
    recordIntimacyChangeV2: (st, key, prev, next, target) => changes.push([key, prev, next, target]),
    isOwnerPrivateKey: () => false,
    appendMemoryV2: (st, bucket, text) => thoughts.push([bucket, text]),
    cfg: {}, peopleEmotion: { applyMoodDeltas: (d, o) => moods.push([d, o.cap]) },
    ...over,
  });
  const f = mk();
  const st = { intimacyState: undefined };
  assert.equal(f(st, 60, 'private:p'), 60, '首帧直接落在目标（四舍五入一位）');
  assert.equal(st.intimacyState.score, 60);
  // 目标跳很高：受 capUp = max(0.3, 1.5*0) 限制，只涨 0.3
  st.intimacyState.at = Date.now();
  const next = f(st, 100, 'private:p');
  assert.equal(next, 60.3);
  assert.equal(changes.length, 1);
  assert.deepEqual(moods[0][0], { joy: 2 });
  assert.equal(moods[0][1], 80);
  assert.ok(logs.lines.some((l) => l.includes('亲密度跨档')));
  // 目标跳很低：受 capDown 限制
  const low = mk();
  const st2 = { intimacyState: { score: 80, target: 80, at: Date.now() } };
  assert.equal(low(st2, 0, 'private:q'), 79.8);
  // 里程碑进 pendingThought
  const withMs = mk({ milestoneFor: () => ({ text: '第一次交心', motivation: 'bond' }) });
  const st3 = { intimacyState: { score: 50, target: 50, at: Date.now() - 10 * 3600_000 } };
  withMs(st3, 90, 'private:r');
  assert.equal(thoughts[0][0], 'pendingThought');
  assert.equal(thoughts[0][1], '第一次交心');
  // 情绪开关关 → 不算 mood
  const off = mk({ resolveEmotionConfig: () => ({ enabled: false }) });
  const st4 = { intimacyState: { score: 10, target: 10, at: Date.now() } };
  const before = moods.length;
  off(st4, 90, 'private:s');
  assert.equal(moods.length, before);
  // 联动抛错只记日志，不影响返回
  const boom = mk({ applyIntimacyMood: () => { throw new Error('mood boom'); } });
  const st5 = { intimacyState: { score: 10, target: 10, at: Date.now() } };
  assert.equal(typeof boom(st5, 90, 'private:t'), 'number');
  assert.ok(logs.lines.some((l) => l.includes('亲密度联动异常')));
});

test('pollSnowlumaStatus：ok 且在线补历史，401 只提示一次，非 ok/抛错都落到 goodError', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const health = { goodCheckedAt: 0 };
  const mk = (over = {}) => createPollSnowlumaStatus({
    noteReceiveHealth: (good, from) => calls.push(['health', good, from]),
    reportSnowlumaHealth: () => calls.push(['report']),
    cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/', accessToken: 'tk' } },
    snowlumaHealth: health,
    setHistoryCatchupBootDone: (v) => calls.push(['setDone', v]),
    catchUpLostHistory: (why) => calls.push(['catchup', why]),
    getHistoryCatchupBootDone: () => false,
    ...over,
  });
  const jsonOk = { ok: true, status: 200, json: async () => ({ status: 'ok', data: { good: 7, online: true } }) };
  globalThis.fetch = async (url, opts) => { calls.push(['fetch', url, opts.method, opts.headers.authorization]); return jsonOk; };
  try {
    await mk()();
    assert.deepEqual(calls.find((c) => c[0] === 'fetch').slice(1), ['http://127.0.0.1:3000/get_status', 'POST', 'Bearer tk']);
    assert.ok(calls.some((c) => c[0] === 'health' && c[1] === 7));
    assert.equal(health.accountOnline, true);
    assert.ok(calls.some((c) => c[0] === 'catchup' && c[1] === '上线'));
    assert.ok(calls.some((c) => c[0] === 'setDone' && c[1] === true));
    assert.equal(typeof health.goodCheckedAt, 'number');
    assert.ok(calls.some((c) => c[0] === 'report'));

    // 401：只提示一次，goodError 记 HTTP 401
    calls.length = 0;
    const errors = [];
    const realErr = console.error;
    console.error = (m) => errors.push(String(m));
    globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ wording: 'unauthorized' }) });
    try {
      const f = mk();
      await f();
      await f();
    } finally { console.error = realErr; }
    assert.equal(errors.length, 1, '401 提示只打一次');
    assert.match(health.goodError, /HTTP 401/);
    // 非 ok 状态码
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await mk()();
    assert.match(health.goodError, /HTTP 500/);
    // 网络抛错
    globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
    await mk()();
    assert.equal(health.goodError, 'ECONNREFUSED');
    // 恢复 ok 会清掉 tokenMismatchLogged
    globalThis.fetch = async () => jsonOk;
    health.tokenMismatchLogged = true;
    await mk()();
    assert.equal(health.tokenMismatchLogged, false);
  } finally { globalThis.fetch = realFetch; }
});

test('releaseTierQuarantine：长隔离里 ping 不放行，探针确认后清冷却/隔离/失败时间，provider 要全档通才解', () => {
  const logs = mkLog();
  const throttled = [];
  const tiers = new Map([['p/a', Date.now() + 5 * 3600_000]]);
  const prov = new Map([['p', Date.now() + 5 * 3600_000]]);
  let saves = 0;
  let bumps = 0;
  const mk = (over = {}) => createReleaseTierQuarantine({
    providerOf: (t) => t.split('/')[0],
    modelTierQuarantine: tiers, modelProviderQuarantine: prov,
    logThrottled: (k, ms, m) => throttled.push([k, m]), log: logs,
    modelTierCooldown: new Map(), tierQuotaStrikes: new Map(), modelTierFailAt: new Map(),
    tiersOfProvider: () => [{ tier: 'p/a' }, { tier: 'p/b' }],
    PING_RELEASE_TIERS: () => new Set(['p/pingable']),
    PROBE_GATE_MIN_LEFT_MS: 30 * 60_000,
    quotaMonitorState: { tiers: { 'p/a': { kind: 'ok' }, 'p/b': { kind: 'ok' } } },
    saveModelChainState: () => { saves += 1; }, bumpModelSelectionEpoch: () => { bumps += 1; },
    ...over,
  });
  assert.equal(mk()('p/a', 'ping', { probe: 'ping' }), 0, '长隔离里 ping 探针不放行');
  assert.ok(throttled.some((t) => t[1].includes('不提前放行')));

  // 剩下的隔离不足 30 分钟 → 允许放行
  const tierQ = new Map([['p/a', Date.now() + 60_000]]);
  const cool = new Map([['p/a', Date.now() + 60_000]]);
  const strikes = new Map([['p/a', 2]]);
  const failAt = new Map([['p/a', 111]]);
  const provShort = new Map([['p', Date.now() + 60_000]]);
  const f2 = mk({ modelTierQuarantine: tierQ, modelTierCooldown: cool, tierQuotaStrikes: strikes, modelTierFailAt: failAt, modelProviderQuarantine: provShort });
  const released = f2('p/a', 'probe', { probe: 'ping' });
  assert.equal(released, 3, '冷却+档隔离+provider 隔离都解开');
  assert.equal(tierQ.has('p/a'), false);
  assert.equal(cool.has('p/a'), false);
  assert.equal(strikes.has('p/a'), false);
  assert.equal(failAt.has('p/a'), false, '升档安静期一起清');
  assert.equal(provShort.has('p'), false);
  assert.equal(saves, 1);
  assert.equal(bumps, 1);
  assert.ok(logs.lines.some((l) => l.includes('隔离已解除')));

  // provider 里有档没探通 → provider 隔离保留
  const prov2 = new Map([['p', Date.now() + 5 * 3600_000]]);
  const f3 = mk({ modelProviderQuarantine: prov2, quotaMonitorState: { tiers: { 'p/a': { kind: 'ok' }, 'p/b': { kind: 'fail' } } } });
  const r3 = f3('p/a', 'probe');
  assert.equal(prov2.has('p'), true, '不是全档通 → 不放整厂');
  assert.equal(r3, 1, '只解该档，不解整厂');
  // 无可释放项 → 0，不存盘
  const savesBefore = saves;
  const f4 = mk({ modelTierQuarantine: new Map(), modelProviderQuarantine: new Map(), modelTierCooldown: new Map() });
  assert.equal(f4('p/zzz', 'noop'), 0);
  assert.equal(saves, savesBefore, '没释放就不存盘');
});