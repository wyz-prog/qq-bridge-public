// /api/status 与 /api/mode 的功能校验（第八刀）。
//
// 这两块是全控制台最危险的：/api/status 里有一条 2026-11 的安全边界（群里的 AI
// 只能看到自己该知道的运行状态，ownerQQ / 白名单 / activity 是跨群管理信息），
// /api/mode 会改全局模式并写穿 DSH。所以断言都压在具体字段和具体副作用上。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createRuntimeStateRoutes, REQUIRED_DEPS } from '../src/console-routes/console-routes-runtime-state.js';
import { readRouteTable } from './lib/bridge-source.mjs';

const requireFromRepo = createRequire(new URL('../package.json', import.meta.url));
const acorn = requireFromRepo('acorn');

const AGENT_VIEW_KEYS = ['dshReady', 'mode', 'role', 'roleMode', 'socialV2Paused'];

function makeDeps(over = {}) {
  const spy = { json: [], logs: [], savedMode: null, sleepBuilt: [], proactiveBuilt: [], cleaned: 0, drained: 0, clearedTimers: 0 };
  const rt = { mode: over.mode ?? 'active', last: '', preset: over.preset ?? '', ready: over.ready ?? true };
  const base = {
    readRoleState: () => over.role ?? { role: 'butler', mode: 'active' },
    readActivityTail: (n) => [{ line: `tail-${n}` }],
    normalizeModeInput: (m) => ({ active: 'active', simulation: 'reserved2', reserved2: 'reserved2', reserved: 'reserved' }[m] ?? ''),
    VALID_MODES: ['active', 'reserved', 'reserved2'],
    readJsonSafe: () => (over.existingModeFile ?? {}),
    atomicWriteJson: (_p, obj) => { spy.savedMode = obj; },
    STATE_DIR: 'D:/tmp/state',
    unwrap: (x) => x,
    log: (m) => { spy.logs.push(m); },
    sendJson: (obj, status = 200) => { spy.json.push({ obj, status }); },
    readBody: async () => over.body ?? {},
    cfg: { ownerQQ: '10086', allow: { groups: ['g1'], private: ['p1'] } },
    socialV2: { paused: false, conversations: over.conversations ?? new Map() },
    snowlumaHealthSnapshot: () => ({ good: 3, hint: 'ok' }),
    v2TurnStartAt: over.v2TurnStartAt ?? new Map(),
    oldestPendingWakeAtV2: (st) => st.__oldest ?? 0,
    pendingWakeMaxWaitMs: () => 90000,
    busyReasonV2: (k) => `busy:${k}`,
    hasRealInflightV2: () => true,
    pendingWakeStats: { staged: 1, merged: 2 },
    steerStats: { captured: 3, messages: 4 },
    api: { settings: { update: over.settingsUpdate ?? (async () => ({ ok: true })) } },
    cleanupSocialForModeChange: () => { spy.cleaned += 1; },
    clearAllSocialV2Timers: () => { spy.clearedTimers += 1; },
    drainAllPromptQueues: () => { spy.drained += 1; },
    reconcileSessionPolicies: () => {},
    setupSleepTimerV2: (k) => { spy.sleepBuilt.push(k); },
    scheduleProactiveCheckV2: (k) => { spy.proactiveBuilt.push(k); },
    getCurrentMode: () => rt.mode,
    getClosedAgentPreset: () => rt.preset,
    getDshReady: () => rt.ready,
    setCurrentMode: (v) => { rt.mode = v; },
    setClosedAgentPreset: (v) => { rt.preset = v; },
    setLastMode: (v) => { rt.last = v; },
  };
  return { deps: { ...base, ...(over.deps || {}) }, spy, rt };
}

const call = (deps, method, pathname, headers = {}) =>
  createRuntimeStateRoutes(deps)({ req: { method, headers }, url: new URL(`http://127.0.0.1${pathname}`) });

test('接线：实参键名与 REQUIRED_DEPS 完全一致', () => {
  const code = readRouteTable();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  let argObj = null;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression'
      && ((n.callee?.type === 'CallExpression' && n.callee.callee?.name === 'createRuntimeStateRoutes')
        || (n.callee?.type === 'MemberExpression' && n.callee.property?.name === 'createRuntimeStateRoutes'))) {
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
  assert.ok(argObj, 'bridge.js 里找不到 createRuntimeStateRoutes 调用');
  const passed = argObj.properties.map((p) => p.key.name).sort();
  const need = [...REQUIRED_DEPS].sort();
  assert.deepEqual(passed, need, `缺少: ${need.filter((n) => !passed.includes(n))} / 多传: ${passed.filter((n) => !need.includes(n))}`);
});

test('status：管理端拿到完整对象', async () => {
  const { deps, spy } = makeDeps({});
  const hit = await call(deps, 'GET', '/api/status');
  assert.equal(hit, true);
  const o = spy.json[0].obj;
  assert.equal(o.ownerQQ, '10086');
  assert.deepEqual(o.allowGroups, ['g1']);
  assert.deepEqual(o.allowPrivate, ['p1']);
  assert.deepEqual(o.activity, [{ line: 'tail-100' }]);
  assert.deepEqual(o.snowluma, { good: 3, hint: 'ok' });
  assert.equal(o.pid, process.pid);
  assert.equal(o.mode, 'active');
});

test('status：带 agent token 只能看到五个字段（跨群信息不得外泄）', async () => {
  const { deps, spy } = makeDeps({});
  await call(deps, 'GET', '/api/status', { 'x-agent-token': 'tk' });
  const o = spy.json[0].obj;
  assert.deepEqual(Object.keys(o).sort(), AGENT_VIEW_KEYS);
  assert.equal(o.ownerQQ, undefined);
  assert.equal(o.allowGroups, undefined);
  assert.equal(o.activity, undefined);
  assert.equal(o.snowluma, undefined);
});

test('status：只有 x-agent-call、没有 token 也必须受限（2026-11 那个坑）', async () => {
  const { deps, spy } = makeDeps({});
  await call(deps, 'GET', '/api/status', { 'x-agent-call': 'readonly' });
  const o = spy.json[0].obj;
  assert.deepEqual(Object.keys(o).sort(), AGENT_VIEW_KEYS);
  assert.equal(o.ownerQQ, undefined);
});

test('status：busyTurns 只报租约内回合，过期残留不报', async () => {
  const now = Date.now();
  const v2TurnStartAt = new Map([
    ['fresh', String(now - 1000)],
    ['stale', String(now - 600000)],
    ['garbage', 'not-a-number'],
  ]);
  const { deps, spy } = makeDeps({ v2TurnStartAt });
  await call(deps, 'GET', '/api/status');
  const busy = spy.json[0].obj.busyTurns;
  assert.deepEqual(busy.map((b) => b.sessionId), ['fresh']);
  assert.ok(busy[0].runningMs >= 1000);
});

test('status：pendingWakes 只列有积压的会话，按最老等待降序，merged 有标记', async () => {
  const now = Date.now();
  const conversations = new Map([
    ['group:a', { pendingWakeReasons: [{ reason: 'msg' }], __oldest: now - 1000 }],
    ['group:b', { pendingWakeReasons: [{ merged: true, reasons: ['msg', 'timer'] }], __oldest: now - 5000 }],
    ['group:c', { pendingWakeReasons: [] }],
  ]);
  const { deps, spy } = makeDeps({ conversations });
  await call(deps, 'GET', '/api/status');
  const pw = spy.json[0].obj.pendingWakes;
  assert.deepEqual(pw.map((p) => p.key), ['group:b', 'group:a']);
  assert.deepEqual(pw[0].reasons, ['merged(msg+timer)']);
  assert.equal(pw[0].queued, 1);
  assert.equal(pw[0].busyReason, 'busy:group:b');
  assert.equal(pw[0].realInflight, true);
});

test('status：pendingWakeLongestWaitMs 取全体最长', async () => {
  const now = Date.now();
  const conversations = new Map([
    ['a', { __oldest: now - 2000 }],
    ['b', { __oldest: now - 9000 }],
    ['c', { __oldest: 0 }],
  ]);
  const { deps, spy } = makeDeps({ conversations });
  await call(deps, 'GET', '/api/status');
  assert.ok(spy.json[0].obj.pendingWakeLongestWaitMs >= 9000);
});

test('mode：非法值给 400，文案列出规范名', async () => {
  const { deps, spy } = makeDeps({ body: { mode: 'nonsense' } });
  const hit = await call(deps, 'POST', '/api/mode');
  assert.equal(hit, true);
  assert.equal(spy.json[0].status, 400);
  assert.match(spy.json[0].obj.error, /active \/ reserved \/ reserved2/);
  assert.equal(spy.savedMode, null, '不该落盘');
});

test('mode：合法值落盘 + 写穿 DSH + 回报 dshSynced', async () => {
  const { deps, spy, rt } = makeDeps({ body: { mode: 'simulation', closedAgentPreset: 'p9' } });
  await call(deps, 'POST', '/api/mode');
  assert.equal(spy.savedMode.mode, 'reserved2', '落盘用内部拼写');
  assert.equal(spy.savedMode.closedAgentPreset, 'p9');
  assert.equal(rt.mode, 'reserved2');
  assert.equal(rt.preset, 'p9');
  assert.equal(spy.json[0].obj.dshSynced, true);
});

test('mode：写穿失败仍写本地，但如实回报 dshSynced=false', async () => {
  const { deps, spy, rt } = makeDeps({
    body: { mode: 'active' },
    settingsUpdate: async () => { throw new Error('DSH 不可达'); },
  });
  await call(deps, 'POST', '/api/mode');
  assert.equal(rt.mode, 'active');
  assert.equal(spy.json[0].obj.dshSynced, false);
  assert.ok(spy.logs.some((m) => /写穿 DSH 设置失败/.test(m)));
});

test('mode：未传 preset 时保留 mode.json 里的原值，显式空串则清空', async () => {
  // 原值取自 state/mode.json（readJsonSafe），不是内存变量 —— 这决定了重启后也能保住 preset
  const { deps, spy } = makeDeps({ body: { mode: 'active' }, existingModeFile: { closedAgentPreset: 'keep-me' } });
  await call(deps, 'POST', '/api/mode');
  assert.equal(spy.savedMode.closedAgentPreset, 'keep-me');

  const { deps: d2, spy: s2 } = makeDeps({ body: { mode: 'active', closedAgentPreset: '' }, existingModeFile: { closedAgentPreset: 'keep-me' } });
  await call(d2, 'POST', '/api/mode');
  assert.equal(s2.savedMode.closedAgentPreset, '');
});

test('mode：离开 reserved 清理一代社交状态', async () => {
  const { deps, spy } = makeDeps({ body: { mode: 'active' }, mode: 'reserved' });
  await call(deps, 'POST', '/api/mode');
  assert.equal(spy.cleaned, 1);
});

test('mode：离开 reserved2 清定时器并清空排队投递', async () => {
  const conversations = new Map([['a', {}]]);
  const { deps, spy } = makeDeps({ body: { mode: 'active' }, mode: 'reserved2', conversations });
  await call(deps, 'POST', '/api/mode');
  assert.equal(spy.clearedTimers, 1);
  assert.equal(spy.drained, 1);
  assert.equal(spy.sleepBuilt.length, 0, '离开时不重建');
});

test('mode：进入 reserved2 为每个会话重建睡眠定时器与主动检查', async () => {
  const conversations = new Map([['a', {}], ['b', {}]]);
  const { deps, spy } = makeDeps({ body: { mode: 'reserved2' }, mode: 'active', conversations });
  await call(deps, 'POST', '/api/mode');
  assert.deepEqual(spy.sleepBuilt, ['a', 'b']);
  assert.deepEqual(spy.proactiveBuilt, ['a', 'b']);
});

test('mode：模式没真变时不清定时器（simulation 与 reserved2 是同一个模式）', async () => {
  const conversations = new Map([['a', {}]]);
  const { deps, spy } = makeDeps({ body: { mode: 'reserved2' }, mode: 'reserved2', conversations });
  await call(deps, 'POST', '/api/mode');
  assert.equal(spy.clearedTimers, 0);
  assert.equal(spy.drained, 0);
  assert.equal(spy.cleaned, 0);
});

test('status：unread 年龄取最早一条有效时间，time=0 的垃圾条目不能把年龄打回 0', async () => {
  const now = Date.now();
  const conversations = new Map([
    ['group:u', { pendingWakeReasons: [{ reason: 'msg' }], __oldest: now - 8000, unread: [{ time: now - 5000 }, { time: 0 }] }],
  ]);
  const { deps, spy } = makeDeps({ conversations });
  await call(deps, 'GET', '/api/status');
  const p = spy.json[0].obj.pendingWakes[0];
  assert.equal(p.unreadCount, 2);
  assert.ok(p.oldestUnreadAgeMs >= 5000 && p.oldestUnreadAgeMs < 9000, `应约 5000ms，实际 ${p.oldestUnreadAgeMs}`);
});

test('status：正好 180000ms 的回合不算 busy（租约边界是「小于」，不是「小于等于」）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const v2TurnStartAt = new Map([
    ['edge', String(1_800_000_000_000 - 180000)],
    ['just-in', String(1_800_000_000_000 - 179999)],
  ]);
  const { deps, spy } = makeDeps({ v2TurnStartAt });
  await call(deps, 'GET', '/api/status');
  const busy = spy.json[0].obj.busyTurns;
  assert.deepEqual(busy.map((b) => b.sessionId), ['just-in'], '整整 3 分钟的那条已经过期了');
});

test('不匹配的方法与路径交回下游', async () => {
  const { deps, spy } = makeDeps({});
  assert.equal(await call(deps, 'POST', '/api/status'), false, 'status 只接受 GET');
  assert.equal(await call(deps, 'GET', '/api/mode'), false, 'mode 只接受 POST');
  assert.equal(spy.json.length, 0);
});