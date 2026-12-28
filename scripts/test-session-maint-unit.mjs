// 会话维护两个搬运工厂直测：reconcileSessionTitles + findSupersededBridgeSessions。
import assert from 'node:assert/strict';
import { createReconcileSessionTitles } from '../src/bridge-reconcile-session-titles.js';
import { createFindSupersededBridgeSessions } from '../src/bridge-find-superseded-bridge-sessions.js';

const unwrap = (raw) => {
  if (!raw || raw.result?.ok === false) throw new Error('bad');
  return raw.result ? raw.result.value : raw;
};
const logs = [];
const base = {
  unwrap, log: (m) => logs.push(m),
  withTimeout: async (p) => p,
  DSH_CONTROL_TIMEOUT_MS: 100,
  DSH_AUTO_TITLE_RE: /自动|新会话|Session/,
};
// 1) dsh 未就绪直接跳过
let r = createReconcileSessionTitles({ ...base, dshReady: false, api: {}, state: {} });
assert.deepEqual(await r(), { ok: false, skipped: 'dsh-not-ready' });

// 2) 列表失败
r = createReconcileSessionTitles({ ...base, dshReady: true, api: { sessions: { list: async () => ({ result: { ok: false } }) } }, state: {} });
assert.deepEqual(await r(), { ok: false, skipped: 'list-failed' });

// 3) 正常对账：只改自动标题/已应用标题，人工标题不动，force 时也改；无会话跳过；改成功计 renamed
const state = {
  sessions: { a: 's1', b: 's2', c: 's3', d: 's4', e: 's5', f: null },
  sessionTitleApplied: { b: '旧自动名' },
};
const appliedCalls = [];
r = createReconcileSessionTitles({
  ...base, dshReady: true, state,
  resolveSessionTitle: async (k) => (k === 'a' ? '目标A' : k === 'b' ? '目标B' : k === 'c' ? '目标C' : k === 'd' ? '' : '目标E'),
  applySessionTitle: async (sid, k) => { appliedCalls.push([sid, k]); return true; },
  api: { sessions: { list: async () => ({ result: { ok: true, value: { items: [
    { sessionId: 's1', title: '自动标题' }, { sessionId: 's2', title: '旧自动名' }, { sessionId: 's3', title: '人工标题' },
    { sessionId: 's5', title: '' }, { sessionId: 's6' },
  ] } } }) } },
});
// 2026-12-27：300713f3（session-prune 改以 DSH API 白名单为真值）给对账结果加了 ids
// —— 调用方要靠它拿到「这次真核对过哪些会话」，不是多写的字段。测试期望同步。
let res = await r();
assert.deepEqual(res, { ok: true, checked: 4, renamed: 3, ids: ['s1', 's2', 's3', 's5', 's6'] });
assert.deepEqual(appliedCalls.map((x) => x[0]).sort(), ['s1', 's2', 's5']);
assert.ok(logs.some((m) => m.includes('改正 3 个')));

// force 时人工标题也改；apply 失败不计 renamed
appliedCalls.length = 0;
res = await r({ force: true });
assert.deepEqual(res, { ok: true, checked: 4, renamed: 4, ids: ['s1', 's2', 's3', 's5', 's6'] });
assert.deepEqual(appliedCalls.map((x) => x[0]).sort(), ['s1', 's2', 's3', 's5']);

// 无改动时不写日志
logs.length = 0;
r = createReconcileSessionTitles({
  ...base, dshReady: true, state: { sessions: { a: 's1' } },
  resolveSessionTitle: async () => '目标A',
  applySessionTitle: async () => false,
  api: { sessions: { list: async () => ({ result: { ok: true, value: { items: [{ sessionId: 's1', name: '目标A' }] } } }) } },
});
res = await r();
assert.deepEqual(res, { ok: true, checked: 1, renamed: 0, ids: ['s1'] });
assert.equal(logs.length, 0);

// ── findSupersededBridgeSessions ──
const now = Date.now();
const mk = (over = {}) => createFindSupersededBridgeSessions({
  sessionFileMtime: () => now - 10 * 86400000,
  canArchiveSession: () => true,
  canArchiveSupersededPrivate: () => false,
  sessionRetentionCfg: () => ({ sweepMinAgeMs: 86400000, sweepLimit: 2, quietMs: 3600000 }),
  readArchivedSessionIds: () => new Set(['arch']),
  state: {
    sessions: { main: 'active1' },
    bridgeSessions: {
      active1: { key: 'main', at: now - 10 * 86400000 },
      '': { key: 'blank', at: now - 10 * 86400000 },
      arch: { key: 'x', at: now - 10 * 86400000 },
      young: { key: 'x', at: now - 1000 },
      nomtime: { key: 'x', at: now - 5 * 86400000, },
      quiet: { key: 'x', at: now - 5 * 86400000 },
      keep: { key: 'x', at: now - 2 * 86400000 },
      'old-ok': { key: 'main', at: now - 3 * 86400000 },
      ...over,
    },
  },
});
let find = mk();
// nomtime/quiet mtime 受控通过 sessionFileMtime 默认返回旧；单独构造 quiet
find = createFindSupersededBridgeSessions({
  sessionFileMtime: () => now - 10 * 86400000,
  canArchiveSession: () => true,
  canArchiveSupersededPrivate: () => false,
  sessionRetentionCfg: () => ({ sweepMinAgeMs: 86400000, sweepLimit: 2, quietMs: 3600000 }),
  readArchivedSessionIds: () => new Set(['arch']),
  state: {
    sessions: { main: 'active1' },
    bridgeSessions: {
      active1: { key: 'main', at: now - 10 * 86400000 },
      '': { key: 'blank', at: now - 10 * 86400000 },
      arch: { key: 'x', at: now - 10 * 86400000 },
      young: { key: 'x', at: now - 1000 },
      quiet: { key: 'x', at: now - 5 * 86400000 },
      keep: { key: 'x', at: now - 2 * 86400000 },
      'old-ok': { key: 'main', at: now - 3 * 86400000 },
      'new-ok': { key: 'main', at: now - 2 * 86400000 },
    },
  },
});
const out = find({ workspaceIds: new Set(['old-ok', 'new-ok', 'keep']) });
assert.deepEqual(out.map((x) => x.sessionId), ['old-ok', 'keep']);
assert.ok(out[0].createdAt <= out[1].createdAt);
// limit=1 与默认 minAge/limit 回退
const capped = find({ limit: 1 });
assert.deepEqual(capped.map((x) => x.sessionId), ['quiet']);
// quiet 项被 mtime 过滤
find = createFindSupersededBridgeSessions({
  sessionFileMtime: () => now - 1000,
  canArchiveSession: () => true,
  canArchiveSupersededPrivate: () => false,
  sessionRetentionCfg: () => ({ sweepMinAgeMs: 86400000, sweepLimit: 5, quietMs: 3600000 }),
  readArchivedSessionIds: () => new Set(),
  state: { sessions: {}, bridgeSessions: { q: { key: 'k', at: now - 5 * 86400000 } } },
});
assert.deepEqual(find(), []);
// 普通归档不放行时靠 supersededPrivate 兜底
let privArgs = null;
find = createFindSupersededBridgeSessions({
  sessionFileMtime: () => 0,
  canArchiveSession: () => false,
  canArchiveSupersededPrivate: (key, sid, ctx) => { privArgs = [key, sid, ctx]; return true; },
  sessionRetentionCfg: () => ({ sweepMinAgeMs: 1000, sweepLimit: 5, quietMs: 3600000 }),
  readArchivedSessionIds: () => new Set(),
  state: { sessions: {}, bridgeSessions: { p1: { key: 'priv', at: now - 5000 } } },
});
assert.deepEqual(find().map((x) => x.sessionId), ['p1']);
assert.equal(privArgs[1], 'p1');
assert.equal(privArgs[2].mtime, 0);
console.log('test-session-maint-unit: 全部通过');