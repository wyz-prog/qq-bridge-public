// 自省与唤醒族（activity GET/POST · reset · retire · wake-self）行为测试（2026-12-14，第三十九刀）
//
// 为什么这五块值得测：它们全都直接改内存态，而且失败方式是「静默」——
// activity 恢复时漏调某个会话的定时器，那个群就再也不主动说话；
// reset 漏掉 owner 跳过判据，老大的私聊记忆会被连根拔掉（2026-10-27 三次事故）；
// retire 漏掉忙判据，在途回合的回复会发不出去且没人知道。
import assert from 'node:assert/strict';
import { createSocialSelfwakeRoutes } from '../src/console-routes/console-routes-social-selfwake.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const URL_OF = (p) => new URL(`http://127.0.0.1:14789${p}`);

function mk(over = {}) {
  const calls = { send: [], log: [], sleep: [], proactive: [], forget: [], retire: [], wake: [], atomic: [] };
  const state = { last: null };
  const ret = () => calls.send[calls.send.length - 1];
  const socialV2 = over.socialV2 ?? { paused: false, conversations: new Map([['private:1', {}], ['group:2', {}]]) };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => state.last?.body ?? over.body ?? {},
    log: (...a) => calls.log.push(a.map(String).join(' ')),
    cfg: {}, currentMode: 'owner',
    state: over.state ?? { sessions: { 'private:1': 'sid-1', 'group:2': 'sid-2' }, sessionPolicies: { 'private:1': 'p' } },
    socialV2,
    api: { events: { forget: (sid) => calls.forget.push(sid) } },
    getSocialV2State: (key) => over.states?.[key] ?? { pendingWakeTimer: null, bootstrapSent: false },
    saveSocialV2State: () => { calls.save = (calls.save ?? 0) + 1; },
    saveState: () => { calls.saveState = true; },
    atomicWriteJson: (p, v) => { calls.atomic.push({ p, v }); if (over.atomicThrows) throw new Error('盘满'); },
    SOCIAL_V2_FILE: '/tmp/social-v2.json',
    clearAllSocialV2Timers: () => { calls.timersCleared = true; },
    clearAllPendingWakeLeases: () => { calls.leasesCleared = true; },
    drainAllPromptQueues: (why) => { calls.drained = why; },
    setupSleepTimerV2: (k) => calls.sleep.push(k),
    scheduleProactiveCheckV2: (k) => calls.proactive.push(k),
    isOwnerPrivateKey: (k) => (over.ownerKeys ? over.ownerKeys.includes(k) : k === 'private:1'),
    stopRetiredSessionWork: (sid, key) => calls.retire.push({ sid, key }),
    forgetAgentToken: () => {},
    isConversationBusyV2: () => over.busy === true,
    modeAllowed: () => over.modeOk !== false,
    tokenCanReadSession: () => over.tokenOk !== false,
    retireSession: (k) => calls.retired = k,
    sendWakePromptV2: (k, reason) => {
      calls.wake.push({ k, reason });
      return over.wakeThrows ? Promise.reject(new Error('上游挂了')) : Promise.resolve();
    },
    sessionEpoch: 7,
    sessionPromises: new Map([['a', 1]]),
    sessionModels: new Map(), modelAppliedSessions: new Map(), reverse: new Map(), collectors: new Map(),
    v2TurnStartAt: new Map(), turnLeaseNoted: new Set(), toolCallNames: new Map(),
    pendingSendToolCalls: new Map(), sendToolSucceededSessions: new Set(),
    pendingWakeKeys: new Set(['private:1']), pendingWakeSince: new Map([['private:1', 1]]),
    seenForwardIds: new Map([['private:1', ['x']]]),
    wakeConfigUpdatedKeys: new Set(['k']), markReadCalledKeys: new Set(['m']), wakeConfigMissCount: new Map([['k', 2]]),
    ...(over.d ?? {}),
  };
  const routes = createSocialSelfwakeRoutes(d);
  return { d, calls, state, ret, run: (k, r) => { state.last = r; return routes[k]({ req: r, url: r.url }); } };
}

const reqOf = (method, body, headers) => {
  const r = { method, headers: headers ?? {}, body };
  r.url = URL_OF('/x');
  return r;
};

console.log('activity');

await ok('GET 返回当前暂停态', async () => {
  const { run, ret } = mk({ socialV2: { paused: true, conversations: new Map() } });
  await run('GET /api/socialV2/activity', reqOf('GET'));
  assert.equal(ret().body.paused, true);
});

await ok('POST paused=true → 清全部定时器并落盘', async () => {
  const { run, ret, calls } = mk();
  await run('POST /api/socialV2/activity', reqOf('POST', { paused: true }));
  assert.equal(calls.timersCleared, true);
  assert.equal(ret().body.paused, true);
  assert.equal(calls.save, 1);
  assert.equal(calls.sleep.length, 0, '暂停时不该再装睡眠定时器');
});

await ok('POST 恢复 → 每个会话都重装睡眠定时器与主动检查', async () => {
  const { run, calls } = mk();
  await run('POST /api/socialV2/activity', reqOf('POST', { paused: false }));
  assert.deepEqual(calls.sleep, ['private:1', 'group:2']);
  assert.deepEqual(calls.proactive, ['private:1', 'group:2']);
});

await ok('POST 只认严格 true 为暂停（"true" 字符串不算）', async () => {
  const { run, ret, calls } = mk();
  await run('POST /api/socialV2/activity', reqOf('POST', { paused: 'true' }));
  assert.equal(ret().body.paused, false);
  assert.equal(calls.sleep.length, 2);
});

console.log('reset');

await ok('owner 私聊被跳过：映射保留、conversations 保留', async () => {
  const { d, run, calls } = mk();
  await run('POST /api/socialV2/reset', reqOf('POST'));
  assert.equal(d.state.sessions['private:1'], 'sid-1', 'owner 私聊映射不能被删');
  assert.equal(d.socialV2.conversations.has('private:1'), true);
  assert.ok(calls.log.some((l) => l.includes('跳过重置 owner 私聊')));
});

await ok('非 owner 会话：映射删除 + 各类按 sid 的表都清掉', async () => {
  const { d, run, calls } = mk();
  await run('POST /api/socialV2/reset', reqOf('POST'));
  assert.equal(d.state.sessions['group:2'], undefined);
  assert.equal(d.socialV2.conversations.has('group:2'), false);
  assert.equal(calls.retire.length, 1);
  assert.equal(calls.retire[0].key, 'group:2');
  assert.deepEqual(calls.forget, ['sid-2'], 'api.events.forget 必须被调用，否则重连会重放快照');
  assert.equal(d.state.sessionPolicies['group:2'], undefined);
});

await ok('全局状态清空：唤醒队列/租约/读标记/暂停位', async () => {
  const { d, run, calls } = mk();
  await run('POST /api/socialV2/reset', reqOf('POST'));
  assert.equal(d.pendingWakeKeys.size, 0);
  assert.equal(d.pendingWakeSince.size, 0);
  assert.equal(d.wakeConfigUpdatedKeys.size, 0);
  assert.equal(d.markReadCalledKeys.size, 0);
  assert.equal(d.wakeConfigMissCount.size, 0);
  assert.equal(calls.leasesCleared, true);
  assert.equal(d.socialV2.paused, false);
  assert.equal(d.sessionPromises.size, 0);
  assert.equal(d.sessionEpoch, 8);
});

await ok('reset 把空状态写进文件（只留 conversations:{}）', async () => {
  const { run, calls } = mk();
  await run('POST /api/socialV2/reset', reqOf('POST'));
  assert.deepEqual(calls.atomic[0], { p: '/tmp/social-v2.json', v: { conversations: {} } });
});

await ok('写空状态文件失败也不 500（只记日志）', async () => {
  const { run, ret, calls } = mk({ atomicThrows: true });
  await run('POST /api/socialV2/reset', reqOf('POST'));
  assert.equal(ret().status, 200);
  assert.ok(calls.log.some((l) => l.includes('写空状态文件失败')));
});

console.log('retire');

await ok('key 空 → 400', async () => {
  const { run, ret } = mk();
  await run('POST /api/socialV2/retire', reqOf('POST', {}));
  assert.equal(ret().status, 400);
});

await ok('key 格式错 → 400', async () => {
  const { run, ret } = mk();
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'wechat:1' }));
  assert.equal(ret().status, 400);
});

await ok('模式不允许 → 403', async () => {
  const { run, ret } = mk({ modeOk: false });
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'group:2' }));
  assert.equal(ret().status, 403);
});

await ok('回合在途 → 409 且带 busy 标记、不调 retireSession', async () => {
  const { run, ret, calls } = mk({ busy: true });
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'group:2' }));
  assert.equal(ret().status, 409);
  assert.equal(ret().body.busy, true);
  assert.equal(ret().body.sessionId, 'sid-2');
  assert.equal(calls.retired, undefined);
});

await ok('正常退役 → 调一次 retireSession 并回报旧映射', async () => {
  const { run, ret, calls } = mk();
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'group:2' }));
  assert.equal(calls.retired, 'group:2');
  assert.equal(ret().body.retired, 'sid-2');
});

await ok('没有映射的 key 也能退役（不报错）', async () => {
  const { run, ret } = mk({ state: { sessions: {}, sessionPolicies: {} } });
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'group:9' }));
  assert.equal(ret().body.ok, true);
  assert.equal(ret().body.retired, null);
});

await ok('id=0（private:0）→ 403，不能靠 modeAllowed 兜底', async () => {
  const { run, ret, calls } = mk();
  await run('POST /api/socialV2/retire', reqOf('POST', { key: 'private:0' }));
  assert.equal(ret().status, 403);
  assert.equal(calls.retired, undefined);
});

await ok('wake-self 的 id=0 同样 403', async () => {
  const { run, ret, calls } = mk();
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:0', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(ret().status, 403);
  assert.equal(calls.wake.length, 0);
});
console.log('wake-self');

await ok('key 空 → 400', async () => {
  const { run, ret } = mk();
  await run('POST /api/socialV2/wake-self', reqOf('POST', {}));
  assert.equal(ret().status, 400);
});

await ok('token 无效 → 403', async () => {
  const { run, ret } = mk({ tokenOk: false });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 'x' }));
  assert.equal(ret().status, 403);
});

await ok('有 token 头就只认头，不认 body.token', async () => {
  const { run, ret } = mk({ tokenOk: false });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 'good' }, { 'x-agent-token': 'bad' }));
  assert.equal(ret().status, 403);
});

await ok('首次唤醒升级为 bootstrap 且置 bootstrapSent', async () => {
  const st = { pendingWakeTimer: null, bootstrapSent: false };
  const { run, ret, calls } = mk({ states: { 'private:1': st } });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(ret().body.reason, 'bootstrap');
  assert.equal(ret().body.firstWake, true);
  assert.equal(st.bootstrapSent, true);
  assert.equal(calls.wake[0].reason, 'bootstrap');
});

await ok('非首次 → selfWake，不重复发 bootstrap', async () => {
  const st = { pendingWakeTimer: null, bootstrapSent: true };
  const { run, ret, calls } = mk({ states: { 'private:1': st } });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(ret().body.reason, 'selfWake');
  assert.equal(ret().body.firstWake, false);
  assert.equal(calls.wake[0].reason, 'selfWake');
});

await ok('已有 pendingWakeTimer → 先清掉再唤醒', async () => {
  const st = { pendingWakeTimer: { fake: 1 }, bootstrapSent: true };
  const { run } = mk({ states: { 'private:1': st } });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(st.pendingWakeTimer, null);
});

await ok('唤醒上游抛错不 500（void + catch 记日志）', async () => {
  const st = { pendingWakeTimer: null, bootstrapSent: true };
  const { run, ret, calls } = mk({ states: { 'private:1': st }, wakeThrows: true });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'private:1', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(ret().status, 200);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.log.some((l) => l.includes('主动唤醒异常')));
});

await ok('模式不允许 → 403（token 对也不行）', async () => {
  const { run, ret } = mk({ modeOk: false });
  await run('POST /api/socialV2/wake-self', reqOf('POST', { key: 'group:2', token: 't' }, { 'x-agent-token': 't' }));
  assert.equal(ret().status, 403);
});

console.log(`\n${pass} passed`);
if (process.exitCode) console.error('有失败用例');