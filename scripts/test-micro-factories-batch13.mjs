// 微型搬运工厂批量直测（第 13 批）：10 个单函数模块（≤30 行那批）。
import assert from 'node:assert/strict';

import { createRefreshAllDefaultWakeConfigsV2 } from '../src/bridge-refresh-all-default-wake-configs-v2.js';
import { createMediaHintFor } from '../src/bridge-media-hint-for.js';
import { createUsableChainTierCount } from '../src/bridge-usable-chain-tier-count.js';
import { createReleaseDailyPause } from '../src/bridge-release-daily-pause.js';
import { createSessionKeyTokenLinesV2 } from '../src/bridge-session-key-token-lines-v2.js';
import { createPauseModelUntilTomorrow } from '../src/bridge-pause-model-until-tomorrow.js';
import { createRecordServeSuccessFor } from '../src/bridge-record-serve-success-for.js';
import { createStartTraeKeepalive } from '../src/bridge-start-trae-keepalive.js';
import { createEnsureFaceTableReadySync } from '../src/bridge-ensure-face-table-ready-sync.js';
import { createArmPendingWakeDrainV2 } from '../src/bridge-arm-pending-wake-drain-v2.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 临时替换定时器，只记回调（避免 setInterval 挂住进程）
function withTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realInt = globalThis.setInterval;
  const realClear = globalThis.clearTimeout;
  const timeouts = [];
  const intervals = [];
  globalThis.setTimeout = (cb, ms) => { timeouts.push({ cb, ms }); return { id: timeouts.length }; };
  globalThis.setInterval = (cb, ms) => { intervals.push({ cb, ms }); return { id: intervals.length }; };
  globalThis.clearTimeout = () => {};
  try { fn({ timeouts, intervals }); } finally {
    globalThis.setTimeout = realSet;
    globalThis.setInterval = realInt;
    globalThis.clearTimeout = realClear;
  }
}

// 1) refreshAllDefaultWakeConfigsV2
{
  let saves = 0;
  const convs = new Map([['a', { id: 'a' }], ['b', { id: 'b' }]]);
  const f = createRefreshAllDefaultWakeConfigsV2({
    refreshDefaultWakeConfigV2: (st) => st.id === 'a',
    saveSocialV2State: () => { saves += 1; },
    socialV2: { conversations: convs },
  });
  assert.equal(f(), true);
  assert.equal(saves, 1);
  const f2 = createRefreshAllDefaultWakeConfigsV2({
    refreshDefaultWakeConfigV2: () => false,
    saveSocialV2State: () => { saves += 1; },
    socialV2: { conversations: convs },
  });
  assert.equal(f2(), false);
  assert.equal(saves, 1, '没变化不落盘');
  const f3 = createRefreshAllDefaultWakeConfigsV2({
    refreshDefaultWakeConfigV2: () => true,
    saveSocialV2State: () => {},
    socialV2: { conversations: new Map() },
  });
  assert.equal(f3(), false, '空会话表不算变化');
  ok('refreshAllDefaultWakeConfigsV2：有变化才落盘');
}

// 2) mediaHintFor
{
  const plain = createMediaHintFor({ currentMode: 'group' });
  assert.equal(plain('k', 'm1', []), '');
  assert.equal(plain('k', 'm1', null), '');
  assert.equal(plain('k', '', ['x']), '');
  const p = plain('k', 'm1', ['x', 'y']);
  assert.match(p, /包含 2 个图片\/表情/);
  assert.match(p, /消息ID=m1/);
  assert.doesNotMatch(p, /图片已随本条消息直接内联/);
  const res = createMediaHintFor({ currentMode: 'reserved2' });
  const r = res('k', 'm2', ['x']);
  assert.match(r, /直接内联/);
  assert.match(r, /qq_tool_call/);
  assert.match(r, /第1人\/第2人/);
  assert.match(r, /不要报幕/);
  ok('mediaHintFor：reserved2 出完整看图要求，其它模式只报数量');
}

// 3) usableChainTierCount
{
  const f = createUsableChainTierCount({
    modelWindowOf: (p, m) => (m === 'big' ? 200000 : 0),
    isChatNoToolTier: (p, m) => m === 'notool',
    providerFullyUncallable: (p) => p === 'dead',
    isTierBlocked: (t) => t === 'blk/ok',
  });
  const chain = [
    { provider: 'ok', model: 'big' },
    { provider: 'ok', model: 'zero' },
    { provider: 'ok', model: 'notool' },
    { provider: 'dead', model: 'big' },
    { provider: 'blk', model: 'ok' },
    { provider: 'ok', model: 'big' },
    null,
  ];
  assert.equal(f(chain), 2);
  assert.equal(f(null), 0);
  assert.equal(f([]), 0);
  ok('usableChainTierCount：窗口/无工具档/整厂不可用/被拦四道门都扣');
}

// 4) releaseDailyPause
{
  let until = Date.now() + 3600_000;
  let reason = 'quota';
  let saves = 0;
  const logs = [];
  const f = createReleaseDailyPause({
    log: (m) => logs.push(m),
    saveModelPause: () => { saves += 1; },
    getModelPausedUntil: () => until,
    setModelPausedUntil: (v) => { until = v; },
    setModelPauseReason: (v) => { reason = v; },
  });
  assert.equal(f('p', 'probe'), true);
  assert.equal(until, 0);
  assert.equal(reason, '');
  assert.equal(saves, 1);
  assert.match(logs[0], /提前解除日配额熔断/);
  assert.equal(f('p', 'probe'), false, '没熔断就不动');
  assert.equal(saves, 1);
  ok('releaseDailyPause：探针通过提前解熔断，未熔断直接 false');
}

// 5) sessionKeyTokenLinesV2
{
  const f = createSessionKeyTokenLinesV2({
    getSocialV2State: (k) => (k === 'group:1' ? { agentToken: 'tk' } : null),
    takeVideoJobNotices: (k) => (k === 'group:1' ? '[视频回执]' : ''),
    takeMemeJobNotices: (k) => '[表情回执]',
  });
  const withToken = f('group:1');
  assert.match(withToken, /【会话 key】group:1/);
  assert.match(withToken, /【会话令牌】tk/);
  assert.match(withToken, /\[视频回执\]\[表情回执\]/);
  const noToken = f('group:2');
  assert.equal(noToken, '[表情回执]');
  ok('sessionKeyTokenLinesV2：无令牌只回执，有令牌 key+token 都在');
}

// 6) pauseModelUntilTomorrow
{
  let until = 0;
  let reason = '';
  let saves = 0;
  const logs = [];
  const f = createPauseModelUntilTomorrow({
    log: (m) => logs.push(m),
    saveModelPause: () => { saves += 1; },
    setModelPausedUntil: (v) => { until = v; },
    setModelPauseReason: (v) => { reason = v; },
  });
  f('quota');
  const d = new Date(until);
  assert.equal(d.getHours(), 0);
  assert.equal(d.getMinutes(), 5);
  assert.ok(until > Date.now(), '必须熔断到未来');
  assert.equal(reason, 'quota');
  assert.equal(saves, 1);
  assert.match(logs[0], /熔断到/);
  ok('pauseModelUntilTomorrow：熔到次日 00:05 并落盘');
}

// 7) recordServeSuccessFor
{
  const cache = new Map();
  const outcomes = [];
  const state = { sessions: { 'group:1': 11, 'group:2': 22, 'group:3': 33 } };
  const f = createRecordServeSuccessFor({
    sessionModelCache: cache,
    recordTierOutcome: (tier, res) => { outcomes.push(`${tier}:${res}`); return 'rec'; },
    SESSION_MODEL_CACHE_TTL_MS: 1000,
    state,
  });
  assert.equal(f('nope'), null, '没会话');
  assert.equal(f('group:1'), null, 'cache 没命中');
  cache.set('11', { provider: 'p', model: 'm', at: Date.now() });
  assert.equal(f('group:1'), 'rec');
  assert.equal(outcomes[0], 'p/m:ok');
  cache.set('22', { provider: 'p', at: Date.now() });
  assert.equal(f('group:2'), null, '缺 model 不记');
  cache.set('33', { provider: 'p', model: 'm', at: Date.now() - 5000 });
  assert.equal(f('group:3'), null, '过期不记');
  const boom = createRecordServeSuccessFor({
    sessionModelCache: { get: () => { throw new Error('x'); } },
    recordTierOutcome: () => 'rec',
    SESSION_MODEL_CACHE_TTL_MS: 1000,
    state,
  });
  assert.equal(boom('group:1'), null, '打点炸了不影响发送');
  ok('recordServeSuccessFor：会话/缓存/TTL 三道门 + 异常兜底');
}

// 8) startTraeKeepalive
{
  let timer = { id: 1 };
  let execCalls = 0;
  const logs = [];
  const f = createStartTraeKeepalive({
    execFile: (bin, args, opt, cb) => {
      execCalls += 1;
      assert.equal(args[0], 'D:/TraeAccounts/keepalive.mjs');
      assert.equal(opt.timeout, 60_000);
      if (execCalls === 1) cb(null, 'line1\n最后一个词\n');
      else if (execCalls === 2) cb(new Error('nope'), '');
      else cb(null, '');
    },
    log: (m) => logs.push(m),
    getTraeKeepaliveTimer: () => timer,
    setTraeKeepaliveTimer: (t) => { timer = t; },
  });
  f();
  assert.equal(execCalls, 0, '已有定时器不重复起');
  timer = null;
  withTimers(({ timeouts, intervals }) => {
    f();
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 90_000);
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 4 * 3600_000);
    assert.ok(timer, '定时器句柄要存回去');
    timeouts[0].cb();
    intervals[0].cb();
    intervals[0].cb();
  });
  assert.equal(execCalls, 3);
  assert.equal(logs[0], '[trae-keepalive] 最后一个词');
  assert.match(logs[1], /失败：nope/);
  assert.match(logs[2], /失败：无输出/);
  ok('startTraeKeepalive：单例、90s 首跑 + 4h 心跳、三类日志');
}

// 9) ensureFaceTableReadySync
{
  let table = null;
  const logs = [];
  const f = createEnsureFaceTableReadySync({
    getFaceTable: () => table,
    loadFaceTable: (file) => {
      assert.equal(file, 'FACE.json');
      return { faces: [{ id: 1 }] };
    },
    setFaceTable: (t) => { table = t; },
    log: (m) => logs.push(m),
    FACE_TABLE_FILE: 'FACE.json',
  });
  f();
  assert.equal(table.faces.length, 1);
  assert.match(logs[0], /本地缓存/);
  table = { faces: [{ id: 1 }, { id: 2 }] };
  f();
  assert.equal(table.faces.length, 2, '已就绪不覆盖');
  assert.equal(logs.length, 1);
  const boom = createEnsureFaceTableReadySync({
    getFaceTable: () => null,
    loadFaceTable: () => { throw new Error('坏文件'); },
    setFaceTable: () => {},
    log: (m) => logs.push(m),
    FACE_TABLE_FILE: 'FACE.json',
  });
  boom();
  assert.match(logs[1], /补载表情表失败：坏文件/);
  const empty = createEnsureFaceTableReadySync({
    getFaceTable: () => null,
    loadFaceTable: () => ({ faces: [] }),
    setFaceTable: () => { throw new Error('不该走到'); },
    log: (m) => logs.push(m),
    FACE_TABLE_FILE: 'FACE.json',
  });
  empty();
  assert.equal(logs.length, 2, '空表不注入也不报错');
  ok('ensureFaceTableReadySync：就绪跳过、缓存补载、坏文件只留痕');
}

// 10) armPendingWakeDrainV2
{
  const drained = [];
  const f = createArmPendingWakeDrainV2({
    oldestPendingWakeAtV2: (st) => st.oldest,
    pendingWakeMaxWaitMs: () => 10_000,
    drainPendingWakeV2: (k) => drained.push(k),
  });
  f('k', null);
  assert.equal(drained.length, 0);
  const busy = { pendingWakeDrainTimer: { id: 1 } };
  f('k', busy);
  assert.equal(drained.length, 0, '已有排空定时器不重挂');
  const idle = { oldest: 0 };
  f('k', idle);
  assert.equal(drained.length, 0, '没有待唤醒不挂');
  withTimers(({ timeouts }) => {
    const over = { oldest: Date.now() - 60_000 };
    f('k1', over);
    assert.equal(timeouts[0].ms, 1000, '超时就 1s 后立刻排');
    const fresh = { oldest: Date.now() - 1000 };
    f('k2', fresh);
    const ms = timeouts[1].ms;
    assert.ok(ms >= 1000 && ms <= 9000, `剩余等待应 1~9s，实际 ${ms}`);
    timeouts[0].cb();
    assert.equal(over.pendingWakeDrainTimer, null, '回调先清句柄');
    assert.deepEqual(drained, ['k1']);
  });
  ok('armPendingWakeDrainV2：单例、超时 1s、未超按剩余等');
}

console.log(`\n${n} 条全绿`);

