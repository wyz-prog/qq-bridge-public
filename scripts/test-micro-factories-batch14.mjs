// 微型搬运工厂批量直测（第 14 批）：10 个单函数模块。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createReportSnowlumaHealth } from '../src/bridge-report-snowluma-health.js';
import { createInspectSendFile } from '../src/bridge-inspect-send-file.js';
import { createHarvestIntoStateV2 } from '../src/bridge-harvest-into-state-v2.js';
import { createMaybeQueueSlangExtraction } from '../src/bridge-maybe-queue-slang-extraction.js';
import { createMergeMessageWakeReasonV2 } from '../src/bridge-merge-message-wake-reason-v2.js';
import { createResolveQuarantineScope } from '../src/bridge-resolve-quarantine-scope.js';
import { createReconcileSessionPolicies } from '../src/bridge-reconcile-session-policies.js';
import { createScheduleSocialReply } from '../src/bridge-schedule-social-reply.js';
import { createScheduleSessionRotateBeforeCompaction } from '../src/bridge-schedule-session-rotate-before-compaction.js';
import { createSaveSendLedgerSoon } from '../src/bridge-save-send-ledger-soon.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function withTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realInt = globalThis.setInterval;
  const realClear = globalThis.clearTimeout;
  const realClrInt = globalThis.clearInterval;
  const timeouts = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unref() { this.unrefed = true; } }; timeouts.push(t); return t; };
  globalThis.setInterval = () => ({ unref() {} });
  globalThis.clearTimeout = () => {};
  globalThis.clearInterval = () => {};
  try { return fn({ timeouts }); } finally {
    globalThis.setTimeout = realSet;
    globalThis.setInterval = realInt;
    globalThis.clearTimeout = realClear;
    globalThis.clearInterval = realClrInt;
  }
}

// 1) reportSnowlumaHealth
{
  const logs = [];
  const health = { degraded: false, reason: '' };
  let snap = { degraded: true, hint: 'receive path stale' };
  const f = createReportSnowlumaHealth({ log: (m) => logs.push(m), snowlumaHealthSnapshot: () => snap, snowlumaHealth: health });
  f();
  assert.equal(health.degraded, true);
  assert.equal(health.reason, 'receive path stale');
  assert.equal(logs.length, 3);
  assert.match(logs[0], /上游不健康/);
  assert.equal(logs[1].startsWith('   这不是桥接的问题'), true);
  f();
  assert.equal(logs.length, 3, '仍然不健康不重复刷');
  snap = { degraded: false, hint: '' };
  f();
  assert.equal(health.degraded, false);
  assert.equal(health.reason, '');
  assert.match(logs[3], /已恢复正常/);
  f();
  assert.equal(logs.length, 4, '健康时不说话');
  const noHint = createReportSnowlumaHealth({ log: (m) => logs.push(m), snowlumaHealthSnapshot: () => ({ degraded: true }), snowlumaHealth: { degraded: false, reason: 'x' } });
  noHint();
  assert.equal(logs[4], '⚠️ SnowLuma 上游不健康：undefined', '缺 hint 就按 undefined 打');
  ok('reportSnowlumaHealth：只在状态翻转时说话，hint 缺失按原样打');
}

// 2) inspectSendFile
{
  const fs = {
    statSync: (p) => {
      if (p === 'missing') throw new Error('ENOENT');
      if (p === 'dir') return { isFile: () => false, size: 1 };
      if (p === 'empty') return { isFile: () => true, size: 0 };
      if (p === 'huge') return { isFile: () => true, size: 5000, mtimeMs: 7 };
      if (p === 'bad.txt') return { isFile: () => true, size: 10, mtimeMs: 7 };
      if (p === 'ok.png') return { isFile: () => true, size: 10, mtimeMs: 7 };
      return { isFile: () => true, size: 10, mtimeMs: 7 };
    },
  };
  const fc = { maxBytes: 1000, allowExt: ['.png', '.jpg'] };
  const f = createInspectSendFile({
    fs, formatBytes: (b) => `${b}B`, path: nodePath, fileCfg: () => fc,
  });
  assert.equal(f('missing').error, '文件不存在');
  assert.equal(f('dir').error, '不是一个普通文件');
  assert.equal(f('empty').error, '文件是空的（0 字节）');
  assert.equal(f('huge').error, '文件太大：5000B，上限 1000B');
  assert.match(f('bad.txt').error, /不允许的文件类型「\.txt」/);
  const good = f('ok.png');
  assert.deepEqual(good, { ok: true, size: 10, name: 'ok.png', ext: '.png', mtimeMs: 7 });
  const free = createInspectSendFile({ fs, formatBytes: (b) => `${b}B`, path: nodePath, fileCfg: () => ({ maxBytes: 1000, allowExt: [] }) });
  assert.equal(free('file.weird').ok, true, 'allowExt 为空表示全放行');
  const dflt = createInspectSendFile({ fs, formatBytes: (b) => `${b}B`, path: nodePath, fileCfg: () => fc });
  assert.equal(dflt('ok.png', { maxBytes: 5, allowExt: [] }).error, '文件太大：10B，上限 5B', '显式传 fc 优先');
  const noExt = createInspectSendFile({ fs, formatBytes: (b) => `${b}B`, path: nodePath, fileCfg: () => fc });
  assert.match(noExt('noext').error, /「无扩展名」/);
  ok('inspectSendFile：不存在/非文件/空/超限/类型五道门 + 无扩展名');
}

// 3) harvestIntoStateV2
{
  const logs = [];
  let saves = 0;
  let think = [{ text: 'x'.repeat(500), motivation: '想说' }, { text: 'b', motivation: '想问' }];
  const f = createHarvestIntoStateV2({
    harvestThoughtsFromMemoryV2: () => think,
    log: (m) => logs.push(m),
    saveSocialV2State: () => { saves += 1; },
  });
  const st = {};
  assert.equal(f('group:1', st), 2);
  assert.equal(st.pendingThoughts.length, 2);
  assert.equal(st.pendingThoughts[0].text.length, 200, '单条截 200 字');
  assert.match(logs[0], /从共同记忆捡到 2 条：想说\/想问/);
  assert.equal(saves, 1);
  think = [];
  assert.equal(f('group:1', st), 0);
  assert.equal(saves, 1, '没捡到不落盘');
  const many = Array.from({ length: 15 }, (_, i) => ({ text: `t${i}`, motivation: 'm' }));
  think = many;
  const st2 = { pendingThoughts: Array.from({ length: 10 }, (_, i) => ({ text: `o${i}` })) };
  assert.equal(f('k', st2), 15);
  assert.equal(st2.pendingThoughts.length, 20, '上限 20 条，老的挤掉');
  assert.equal(st2.pendingThoughts[19].text, 't14');
  const boom = createHarvestIntoStateV2({
    harvestThoughtsFromMemoryV2: () => { throw new Error('记忆库锁死'); },
    log: (m) => logs.push(m),
    saveSocialV2State: () => {},
  });
  assert.equal(boom('k', {}), 0);
  assert.match(logs[logs.length - 1], /记忆捡取失败 k: 记忆库锁死/);
  ok('harvestIntoStateV2：截 200 字、上限 20 条、异常只留痕');
}

// 4) maybeQueueSlangExtraction
{
  const queued = [];
  const cooldowns = new Map();
  const windows = new Map();
  const base = {
    queueSlangTask: (fn) => queued.push(fn),
    runSlangExtraction: (k) => { queued.push(`run:${k}`); },
    cfg: { slang: { enabled: true, extractCooldownMs: 1000, extractMinMessages: 3 } },
    dshReady: true,
    slangExtractionCooldowns: cooldowns,
    slangWindows: windows,
  };
  const f = createMaybeQueueSlangExtraction(base);
  windows.set('k', ['1', '2']);
  f('k');
  assert.equal(queued.length, 0, '消息不够不排');
  windows.set('k', ['1', '2', '3']);
  f('k');
  assert.equal(queued.length, 1);
  assert.ok(cooldowns.get('k') > 0, '排了就落冷却');
  f('k');
  assert.equal(queued.length, 1, '冷却内不重排');
  queued[0]();
  assert.equal(queued[1], 'run:k', '任务回调真的去抽词');
  const off = createMaybeQueueSlangExtraction({ ...base, cfg: { slang: { enabled: false } } });
  off('k');
  assert.equal(queued.length, 2, '关掉就完全不动');
  const notReady = createMaybeQueueSlangExtraction({ ...base, dshReady: false });
  notReady('k');
  assert.equal(queued.length, 2, 'DSH 没就绪不动');
  const defaults = createMaybeQueueSlangExtraction({ ...base, cfg: { slang: { enabled: true } } });
  const w2 = new Map([['z', Array.from({ length: 10 }, (_, i) => `${i}`)]]);
  defaults.slangWindows = w2;
  windows.set('z', w2.get('z'));
  defaults('z');
  assert.equal(queued.length, 3, '默认门槛 10 条（这里刚好够）');
  ok('maybeQueueSlangExtraction：开关/就绪/冷却/条数四道门 + 默认阈值');
}

// 5) mergeMessageWakeReasonV2
{
  const prio = { urgent: 9, chat: 3, poke: 5 };
  const f = createMergeMessageWakeReasonV2({ wakePriorityV2: (r) => prio[r] ?? 1 });
  const st = { pendingWakeReasons: [] };
  assert.equal(f(st, 'chat', 3, 1000), false, '首条不合并');
  const first = st.pendingWakeReasons[0];
  assert.deepEqual([first.reason, first.reasons, first.seq, first.at, first.firstAt], ['chat', ['chat'], 3, 1000, 1000]);
  assert.equal(f(st, 'urgent', 7, 2000), true);
  assert.equal(first.reason, 'urgent', '高优先级顶到最前');
  assert.deepEqual(first.reasons, ['urgent', 'chat']);
  assert.equal(first.seq, 7);
  assert.equal(first.at, 2000);
  assert.equal(first.firstAt, 1000);
  assert.equal(f(st, 'chat', 2, 3000), true);
  assert.deepEqual(first.reasons, ['urgent', 'chat'], '去重且不降 seq');
  assert.equal(first.seq, 7);
  // 老条目（没有 reasons 数组）
  const legacy = { pendingWakeReasons: [{ merged: true, reason: 'poke', seq: 'x', at: 500 }] };
  assert.equal(f(legacy, 'chat', 1, 900), true);
  const e = legacy.pendingWakeReasons[0];
  assert.deepEqual(e.reasons, ['poke', 'chat']);
  assert.equal(e.seq, 1, 'seq 非数字按 0 起算');
  assert.equal(e.firstAt, 500, 'firstAt 缺就回填 at');
  assert.equal(e.at, 900);
  // 上限 8 条
  const many = { pendingWakeReasons: [{ merged: true, reasons: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], reason: 'a' }] };
  f(many, 'urgent', 9, 1);
  assert.equal(many.pendingWakeReasons[0].reasons.length, 8, '最多留 8 条理由');
  assert.equal(many.pendingWakeReasons[0].reasons[0], 'urgent');
  ok('mergeMessageWakeReasonV2：合并去重、优先级排序、seq 只增、上限 8');
}

// 6) resolveQuarantineScope
{
  const seen = [];
  const f = createResolveQuarantineScope({
    resolveQuotaScopePolicy: (arg) => { seen.push(arg); return 'scope'; },
    providerOf: (tier) => tier.split('/')[0],
    isRateOnly: (s) => String(s).includes('rate'),
    chainPolicy: () => ({ quotaScopePolicy: { a: 1 }, protectedProviders: ['p1'], accountLevelProviders: ['p2'] }),
    MODEL_SCOPED_QUOTA_RE: /model/i,
  });
  assert.equal(f('prov/model', 'rate limited'), 'scope');
  assert.equal(seen[0].provider, 'prov');
  assert.equal(seen[0].tier, 'prov/model');
  assert.deepEqual(seen[0].policy, { a: 1 });
  assert.deepEqual(seen[0].protectedProviders, ['p1']);
  assert.equal(seen[0].isRateOnly('rate'), true);
  assert.equal(seen[0].isModelScoped('model-scoped'), true);
  assert.equal(seen[0].isModelScoped('nope'), false);
  f(null, 'x');
  assert.equal(seen[1].tier, null);
  assert.equal(seen[1].provider, '', 'tier 空串化后照样能反推');
  assert.deepEqual(seen[1].opts, {}, 'opts 默认空对象');
  ok('resolveQuarantineScope：透传档位/厂商/策略 + 两个判定器');
}

// 7) reconcileSessionPolicies
{
  const retired = [];
  const state = { sessions: { a: 1, b: 2, c: 3 } };
  const f = createReconcileSessionPolicies({
    isCurrentSession: (k) => k === 'b',
    retireSession: (k) => retired.push(k),
    dshPresetIds: () => [],
    state,
  });
  f();
  assert.deepEqual(retired, [], 'preset 清单为空时一个都不许退役');
  const f2 = createReconcileSessionPolicies({
    isCurrentSession: (k) => k === 'b',
    retireSession: (k) => retired.push(k),
    dshPresetIds: () => ['qq-chat-v2'],
    state,
  });
  f2();
  assert.deepEqual(retired, ['a', 'c']);
  // 接线传错类型要在构造时就炸，别拖到 getDshPresetIds().length 才报「不是函数」
  assert.throws(
    () => createReconcileSessionPolicies({ isCurrentSession: () => true, retireSession: () => {}, dshPresetIds: ['qq-chat-v2'], state }),
    /deps\.dshPresetIds 必须是函数/,
    'dshPresetIds 传数组 → 构造时报 TypeError',
  );
  ok('reconcileSessionPolicies：清单空=不判定，否则退掉非当前会话');
}

// 8) scheduleSocialReply
{
  const logs = [];
  const delivered = [];
  const pendingTimers = new Map();
  const social = { pendingTimers };
  const f = createScheduleSocialReply({
    randInt: (a, b) => b,
    log: (m) => logs.push(m),
    deliverPrompt: (key, text, opt) => { delivered.push({ key, text, opt }); return Promise.resolve(); },
    social,
  });
  withTimers(({ timeouts }) => {
    f('group:1', '你好', 1000, 9000, '寒暄');
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 9000, '延迟取 randInt 上界');
    assert.match(logs[0], /延迟 9s 后投递/);
    assert.equal(pendingTimers.get('group:1').size, 1);
    timeouts[0].cb();
    assert.equal(pendingTimers.has('group:1'), false, '投递后定时器清干净');
    assert.equal(delivered[0].opt.farewell, false);
    assert.deepEqual(delivered[0].opt.media, []);
    // 同一 key 挂两个：先清一个仍保留集合
    f('group:2', 'a', 1, 2, '甲');
    f('group:2', 'b', 1, 2, '乙');
    assert.equal(pendingTimers.get('group:2').size, 2);
    timeouts[1].cb();
    assert.equal(pendingTimers.get('group:2').size, 1, '还剩一个就不删 key');
  });
  // 投递失败要留痕（catch 在微任务里兑现，要等一拍）
  {
    const failing = createScheduleSocialReply({
      randInt: () => 1,
      log: (m) => logs.push(m),
      deliverPrompt: () => Promise.reject(new Error('发送炸了')),
      social: { pendingTimers: new Map() },
    });
    withTimers(({ timeouts: t2 }) => {
      failing('group:3', 'x', 1, 2, '失败用例', true, ['m1']);
      t2[0].cb();
    });
    await new Promise((r) => setImmediate(r));
    assert.match(logs[logs.length - 1], /社交投递异常 group:3: 发送炸了/);
  }
  ok('scheduleSocialReply：延迟投递、定时器清账、失败留痕');
}

// 9) scheduleSessionRotateBeforeCompaction
{
  const logs = [];
  const dropped = [];
  const retired = [];
  let epoch = 5;
  const state = { sessions: { 'group:1': 's1', 'group:2': 's2' } };
  const f = createScheduleSessionRotateBeforeCompaction({
    log: (m) => logs.push(m),
    dropStickySession: (k) => dropped.push(k),
    retireSession: (k) => retired.push(k),
    state,
    getModelSelectionEpoch: () => epoch,
    setModelSelectionEpoch: (v) => { epoch = v; },
  });
  withTimers(({ timeouts }) => {
    f('group:1', 's1', '[压缩规避] 换会话');
    f('group:2', 'OLD', '[压缩规避] 换会话');
    assert.equal(timeouts.length, 2);
    timeouts[0].cb();
    assert.deepEqual(dropped, ['group:1']);
    assert.deepEqual(retired, ['group:1']);
    assert.equal(epoch, 6, '换会话要抬 epoch');
    assert.match(logs[0], /压缩规避/);
    timeouts[1].cb();
    assert.equal(dropped.length, 1, '期间会话已变就不动');
    const boom = createScheduleSessionRotateBeforeCompaction({
      log: (m) => logs.push(m),
      dropStickySession: () => { throw new Error('锁'); },
      retireSession: () => {},
      state,
      getModelSelectionEpoch: () => epoch,
      setModelSelectionEpoch: () => {},
    });
    boom('group:1', 's1', 'w');
    timeouts[2].cb();
    assert.match(logs[logs.length - 1], /换会话失败（忽略，退回让 DSH 压缩）：锁/);
  });
  ok('scheduleSessionRotateBeforeCompaction：会话已变跳过、成功抬 epoch、失败只留痕');
}

// 10) saveSendLedgerSoon
{
  const writes = [];
  let timer = null;
  const ledger = new Map([['a', Array.from({ length: 30 }, (_, i) => i)], ['b', []], ['c', 'notarray']]);
  const f = createSaveSendLedgerSoon({
    recentSendLedger: ledger,
    fs: { writeFileSync: (p, s) => writes.push({ p, s }) },
    getSendLedgerTimer: () => timer,
    setSendLedgerTimer: (t) => { timer = t; },
    SEND_LEDGER_FILE: 'LEDGER.json',
  });
  withTimers(({ timeouts }) => {
    f();
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 1500);
    assert.ok(timer, '句柄要存');
    assert.equal(timeouts[0].unrefed, true, '不阻塞进程退出');
    f();
    assert.equal(timeouts.length, 1, '已挂就不重挂');
    timeouts[0].cb();
    assert.equal(timer, null, '落盘前先清句柄');
    const body = JSON.parse(writes[0].s);
    assert.equal(writes[0].p, 'LEDGER.json');
    assert.equal(body.ledger.a.length, 20, '每 key 只留最近 20 条');
    assert.equal(body.ledger.b, undefined, '空数组不写');
    assert.equal(body.ledger.c, undefined, '非数组不写');
  });
  const failing = createSaveSendLedgerSoon({
    recentSendLedger: new Map(),
    fs: { writeFileSync: () => { throw new Error('磁盘满'); } },
    getSendLedgerTimer: () => timer,
    setSendLedgerTimer: (t) => { timer = t; },
    SEND_LEDGER_FILE: 'LEDGER.json',
  });
  withTimers(({ timeouts }) => {
    failing();
    timeouts[0].cb(); // 不抛就是过
  });
  ok('saveSendLedgerSoon：1.5s 合并写、每 key 20 条、空/非数组丢、写失败吞掉');
}

console.log(`\n${n} 条全绿`);

