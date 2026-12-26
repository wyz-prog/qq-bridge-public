// 会话生命周期端点的功能校验（第七刀）。
//
// 这块代码历史上有两次事故（2026-10-27 私聊被误清），所以测试重点不是「能跑」，
// 而是「守卫还在」：owner 私聊没 force 必须拒、私聊永远不归档。
//
// 另外一组是接线校验：bridge.js 里传给工厂的实参键名必须与 REQUIRED_DEPS 完全一致。
// 少传一个 deps，运行时才炸（而且往往炸在 reset 这种低频路径上），所以要在测试里挡住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createSessionLifecycleRoutes, REQUIRED_DEPS } from '../src/console-routes/console-routes-session-lifecycle.js';
import { readRouteTable } from './lib/bridge-source.mjs';

const requireFromRepo = createRequire(new URL('../package.json', import.meta.url));
const acorn = requireFromRepo('acorn');

const TMP = path.join(process.env.TEMP || 'D:/tmp', 'lifecycle-test-activity.log');

/** 造一套假 deps；返回 { deps, spy } */
// 样本目录必须跨平台构造：写死 'D:/tmp/state' 在 Linux 上被 path.resolve 当成相对路径，
// 「cwd 是否在 state 下」的判据全落空，workspace/reset 会安静地返回空结果（CI 红的根因）。
// 2026-12-19 由宽测失败留证查出（本地 Windows 三遍全绿）。
const SAMPLE_STATE = path.resolve('probe-state');
const OUTSIDE_STATE = path.resolve('probe-elsewhere');

function makeDeps(over = {}) {
  const spy = {
    json: [],
    logs: [],
    archived: [],
    stopped: [],
    epoch: 0,
    saved: 0,
    savedV2: 0,
  };
  const mkMap = () => new Map();
  const base = {
    readBody: async () => over.body ?? {},
    sendJson: (obj, status = 200) => { spy.json.push({ obj, status }); },
    isOwnerPrivateKey: (k) => /^private:/.test(k),
    markRetiredSessionTitle: async () => {},
    cancelPendingEntry: async () => {},
    drainPromptQueue: () => {},
    drainAllPromptQueues: () => {},
    cancelSocialTimers: () => {},
    clearSocialV2Timers: () => {},
    cancelAllSocialTimers: () => {},
    clearAllSocialV2Timers: () => {},
    dropPendingWakeKey: () => {},
    saveSocialV2State: () => { spy.savedV2 += 1; },
    saveState: () => { spy.saved += 1; },
    log: (m) => { spy.logs.push(m); },
    forgetAgentToken: () => {},
    withTimeout: async (p) => p,
    canArchiveSession: over.canArchive ?? (() => true),
    unwrap: (x) => x,
    reverse: mkMap(),
    sendToolSucceededSessions: new Set(),
    pendingSendToolCalls: mkMap(),
    v2TurnStartAt: mkMap(),
    turnLeaseNoted: new Set(),
    toolCallNames: mkMap(),
    pending: mkMap(),
    queued: new Set(),
    queuedHintAt: mkMap(),
    sessionPromises: mkMap(),
    slangWindows: mkMap(),
    slangExtractionCooldowns: mkMap(),
    slangSubmitTimes: mkMap(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    wakeConfigMissCount: mkMap(),
    modelAppliedSessions: mkMap(),
    collectors: mkMap(),
    messageMediaStore: mkMap(),
    seenForwardIds: mkMap(),
    CONVERSATION_TOKENS: mkMap(),
    KNOWN_AGENT_TOKENS: mkMap(),
    state: { sessions: { 'private:1': 'sid-old', 'group:2': 'sid-g' }, sessionPolicies: { 'private:1': {} } },
    social: { recentMessages: mkMap(), pendingSummaries: mkMap(), states: mkMap(), silentContext: mkMap(), silentTurns: mkMap(), exitingSessions: mkMap() },
    socialV2: { conversations: mkMap() },
    api: {
      stopSessionWork: async (sid) => { spy.stopped.push(sid); },
      workspace: { archiveSession: async ({ sessionId }) => { spy.archived.push(sessionId); } },
      sessions: { list: async () => ({ items: over.items ?? [] }) },
    },
    DSH_CONTROL_TIMEOUT_MS: 1000,
    STATE_DIR: SAMPLE_STATE,
    ACTIVITY_LOG: TMP,
    bumpSessionEpoch: () => { spy.epoch += 1; },
  };
  return { deps: { ...base, ...(over.deps || {}) }, spy };
}

const call = (deps, method, pathname) =>
  createSessionLifecycleRoutes(deps)({ req: { method }, url: new URL(`http://127.0.0.1${pathname}`) });

test('接线：bridge.js 传入的实参键名与 REQUIRED_DEPS 完全一致', () => {
  const code = readRouteTable();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  let argObj = null;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression'
      && ((n.callee?.type === 'CallExpression' && n.callee.callee?.name === 'createSessionLifecycleRoutes')
        || (n.callee?.type === 'MemberExpression' && n.callee.property?.name === 'createSessionLifecycleRoutes'))) {
      argObj = n.arguments[0];
    }
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') walk(x); }
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  assert.ok(argObj, 'bridge.js 里找不到 createSessionLifecycleRoutes 调用');
  const passed = argObj.properties.map((p) => p.key.name).sort();
  const need = [...REQUIRED_DEPS].sort();
  assert.deepEqual(passed, need, `接线不一致\n缺少: ${need.filter((n) => !passed.includes(n))}\n多传: ${passed.filter((n) => !need.includes(n))}`);
});

test('session/reset：没 key 给 404，且不进入任何清理', async () => {
  const { deps, spy } = makeDeps({ body: {} });
  const hit = await call(deps, 'POST', '/api/session/reset');
  assert.equal(hit, true);
  assert.equal(spy.json[0].status, 404);
  assert.equal(spy.json[0].obj.error, '会话不存在');
  assert.equal(spy.epoch, 0);
});

test('session/reset：key 不在映射里同样 404', async () => {
  const { deps, spy } = makeDeps({ body: { key: 'group:999' } });
  await call(deps, 'POST', '/api/session/reset');
  assert.equal(spy.json[0].status, 404);
});

test('session/reset：owner 私聊没 force 必须 403，且记忆载体原样保留', async () => {
  const { deps, spy } = makeDeps({ body: { key: 'private:1' } });
  await call(deps, 'POST', '/api/session/reset');
  assert.equal(spy.json[0].status, 403);
  assert.match(spy.json[0].obj.error, /owner 私聊受保护/);
  // 这是事故那条线：映射不能被删
  assert.equal(deps.state.sessions['private:1'], 'sid-old');
  assert.equal(spy.epoch, 0);
  assert.equal(spy.archived.length, 0);
});

test('session/reset：owner 私聊 force=true 才执行，且按守卫不归档', async () => {
  const { deps, spy } = makeDeps({ body: { key: 'private:1', force: 'true' }, canArchive: () => false });
  await call(deps, 'POST', '/api/session/reset');
  assert.equal(deps.state.sessions['private:1'], undefined);
  assert.equal(deps.state.sessionPolicies['private:1'], undefined);
  assert.equal(spy.epoch, 1);
  assert.equal(spy.archived.length, 0, '私聊不许归档');
  assert.equal(spy.json[0].obj.archived, '');
  assert.ok(spy.logs.some((m) => /守卫生效/.test(m)));
});

test('session/reset：群聊照常停止并归档，各类容器逐项清空', async () => {
  const { deps, spy } = makeDeps({ body: { key: 'group:2' }, canArchive: () => true });
  deps.social.states.set('group:2', {});
  deps.slangWindows.set('group:2', []);
  deps.wakeConfigMissCount.set('group:2', 3);
  deps.seenForwardIds.set('group:2', new Set());
  deps.reverse.set('sid-g', 'group:2');
  await call(deps, 'POST', '/api/session/reset');
  assert.equal(deps.state.sessions['group:2'], undefined);
  assert.equal(deps.reverse.has('sid-g'), false);
  assert.equal(deps.social.states.has('group:2'), false);
  assert.equal(deps.slangWindows.has('group:2'), false);
  assert.equal(deps.wakeConfigMissCount.has('group:2'), false);
  assert.equal(deps.seenForwardIds.has('group:2'), false);
  assert.deepEqual(spy.stopped, ['sid-g']);
  assert.deepEqual(spy.archived, ['sid-g']);
  assert.equal(spy.json[0].obj.ok, true);
  assert.equal(spy.json[0].obj.archived, 'sid-g');
  assert.equal(spy.saved, 1);
  assert.equal(spy.savedV2, 1);
});

test('session/reset：停止会话抛错也不影响后续归档', async () => {
  const { deps, spy } = makeDeps({ body: { key: 'group:2' } });
  deps.api.stopSessionWork = async () => { throw new Error('DSH 挂了'); };
  await call(deps, 'POST', '/api/session/reset');
  assert.ok(spy.logs.some((m) => /停止旧会话失败/.test(m)));
  assert.deepEqual(spy.archived, ['sid-g']);
});

test('workspace/reset：只归档 cwd 在 state 下的根会话，子代理跳过', async () => {
  const items = [
    { sessionId: 'a', cwd: path.join(SAMPLE_STATE, 'x') },
    { sessionId: 'b', cwd: path.join(SAMPLE_STATE, 'y'), origin: 'subagent' },
    { sessionId: 'c', cwd: path.join(OUTSIDE_STATE, 'z') },
    { sessionId: 'd', cwd: path.join(SAMPLE_STATE, 'w'), parentSessionId: 'p' },
  ];
  const { deps, spy } = makeDeps({ items, canArchive: () => true });
  const hit = await call(deps, 'POST', '/api/workspace/reset');
  assert.equal(hit, true);
  // 只有 a 是 state 下的根会话；b 子代理、d 有父会话、c 不在 state 下
  assert.deepEqual(spy.stopped, ['a']);
  assert.deepEqual(spy.archived, ['a']);
});

test('workspace/reset：Windows 下 cwd 大小写不同也算在 state 下（win32 路径不分大小写）', async () => {
  // 把 process.platform 临时钉成 win32，这样在 Linux CI 上也走同一条分支：
  // 变异版（=== 改 !==）会落到大小写敏感的 else，大写 cwd 就不再被认成 state 下。
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    const items = [{ sessionId: 'sid-upper', cwd: path.join(SAMPLE_STATE, 'Big').toUpperCase() }];
    const { deps, spy } = makeDeps({ items, canArchive: () => true });
    await call(deps, 'POST', '/api/workspace/reset');
    assert.deepEqual(spy.stopped, ['sid-upper'], 'win32 下大小写不同也应算在 state 下');
  } finally {
    Object.defineProperty(process, 'platform', desc);
  }
});

test('workspace/reset：私聊会话只停不归档，群聊归档，计数分开', async () => {
  const items = [
    { sessionId: 'sid-p', cwd: path.join(SAMPLE_STATE, 'p') },
    { sessionId: 'sid-g2', cwd: path.join(SAMPLE_STATE, 'g') },
  ];
  const { deps, spy } = makeDeps({
    items,
    canArchive: (key) => key === 'group:2',
    deps: { state: { sessions: { 'private:1': 'sid-p', 'group:2': 'sid-g2' }, sessionPolicies: {} } },
  });
  await call(deps, 'POST', '/api/workspace/reset');
  assert.deepEqual(spy.stopped.sort(), ['sid-g2', 'sid-p'], '两个都要停');
  assert.deepEqual(spy.archived, ['sid-g2'], '只有群聊归档');
  assert.equal(spy.json[0].obj.stoppedCount, 2);
  assert.equal(spy.json[0].obj.archivedCount, 1);
});

test('workspace/reset：整体清空，映射与 token 表都归零', async () => {
  const { deps, spy } = makeDeps({ items: [] });
  deps.CONVERSATION_TOKENS.set('k', 'v');
  deps.KNOWN_AGENT_TOKENS.set('t', 'v');
  deps.social.states.set('group:2', {});
  deps.slangSubmitTimes.set('group:2', []);
  deps.pending.set('group:2', { timer: setTimeout(() => {}, 10) });
  await call(deps, 'POST', '/api/workspace/reset');
  assert.deepEqual(deps.state.sessions, {});
  assert.deepEqual(deps.state.sessionPolicies, {});
  assert.equal(deps.CONVERSATION_TOKENS.size, 0);
  assert.equal(deps.KNOWN_AGENT_TOKENS.size, 0);
  assert.equal(deps.social.states.size, 0);
  assert.equal(deps.slangSubmitTimes.size, 0);
  assert.equal(deps.pending.size, 0);
  assert.equal(spy.json[0].obj.ok, true);
  assert.equal(spy.saved, 1);
  assert.equal(spy.savedV2, 1);
});

test('workspace/reset：sessions.list 抛错也要把本地状态清干净', async () => {
  const { deps, spy } = makeDeps({ items: [] });
  deps.api.sessions.list = async () => { throw new Error('DSH 不可达'); };
  await call(deps, 'POST', '/api/workspace/reset');
  assert.deepEqual(deps.state.sessions, {});
  assert.equal(spy.json[0].obj.ok, true);
});

test('不匹配的路径一律交回下游（返回 false）', async () => {
  const { deps, spy } = makeDeps({});
  assert.equal(await call(deps, 'GET', '/api/session/reset'), false, 'GET 不该命中');
  assert.equal(await call(deps, 'POST', '/api/other'), false);
  assert.equal(spy.json.length, 0);
});

test.after(() => { try { fs.unlinkSync(TMP); } catch {} });