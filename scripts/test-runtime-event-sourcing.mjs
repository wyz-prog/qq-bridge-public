// 阶段 3 判据：事件溯源——事件日志是真相源，state.json 降为可重建缓存。
// 目标（交接文档阶段 3）：
//   - 运行态变更全记进事件日志（追加写），state.json 可从事件重放还原；
//   - 加 status(observed/inferred/confirmed)、source_ref、writer、dedupe_key、observed_at；
//   - inferred 不注入成事实（防推断被当 observed）；
//   - 不动现有审计哈希链，另起 state/runtime-events.jsonl，保住可回滚。
// 红线（判据必须锁住）：
//   - 删掉 state.json 能从事件日志逐条重放还原 venue/generation；
//   - 重复事件（同 dedupe_key）被吃掉，不重复涨代次；
//   - inferred 状态不进注入文案（不写成"此刻的她在 QQ"这种事实句）；
//   - 每条事件带 source_ref / writer / observed_at / status 元数据；
//   - 坏行跳过不崩；重放确定性（同日志两次结果一致）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 模块不存在时 import 失败即「先红」证据。
const log = await import('../src/runtime/runtime-event-log.mjs').catch((e) => {
  console.error('[RED] runtime-event-log 模块不存在：' + (e?.code || e?.message || e));
  return null;
});
const bridge = await import('../src/runtime/runtime-event-bridge.mjs').catch(() => null);

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-log-'));
  return {
    dir,
    events: path.join(dir, 'runtime-events.jsonl'),
    state: path.join(dir, 'shared-runtime-state.json')
  };
}

test('S1 模块存在且导出核心 API', () => {
  assert.ok(log, 'runtime-event-log 模块必须存在');
  for (const k of ['VALID_STATUS', 'appendRuntimeEvent', 'readRuntimeEvents',
    'rebuildStateFromEvents', 'recordRuntimeEvent']) {
    assert.equal(typeof log[k] === 'function' || k === 'VALID_STATUS', true, `${k} 必须导出`);
  }
});

test('S2 每条事件带 status/source_ref/writer/dedupe_key/observed_at 元数据', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  const r = log.appendRuntimeEvent(events, {
    type: 'venue-enter', venue: 'qq', status: 'observed',
    source_ref: 'qq-message:123', writer: 'bridge.js', dedupeKey: 'qq-123'
  }, 1000);
  assert.equal(r.ok, true);
  const lines = fs.readFileSync(events, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const e = JSON.parse(lines[0]);
  assert.equal(e.status, 'observed');
  assert.equal(e.source_ref, 'qq-message:123');
  assert.equal(e.writer, 'bridge.js');
  assert.equal(e.dedupeKey, 'qq-123');
  assert.equal(e.observed_at, new Date(1000).toISOString());
  assert.ok(e.type === 'venue-enter' && e.venue === 'qq');
});

test('S3 status 白名单：observed/inferred/confirmed 合法，其他 fail-closed', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  assert.deepEqual([...log.VALID_STATUS].sort(), ['confirmed', 'inferred', 'observed']);
  const { events } = fresh();
  const r = log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'qq', status: 'bogus' });
  assert.equal(r.ok, false, '非法 status 必须拒绝');
  assert.equal(fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim() : '', '', '不得写出非法事件');
});

test('S4 删掉 state.json 能从事件日志逐条重放还原 venue/generation', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events, state } = fresh();
  const seq = [
    { type: 'venue-enter', venue: 'qq', status: 'observed', source_ref: 'qq:a', writer: 'bridge.js', dedupeKey: 'a' },
    { type: 'presence-change', presence: 'AWAY', status: 'observed', source_ref: 'presence:1', writer: 'presence', dedupeKey: 'b' },
    { type: 'activity', text: '在游乐场写了一张便签', status: 'confirmed', source_ref: 'audit:1', writer: 'scheduler', dedupeKey: 'c' }
  ];
  seq.forEach((e, i) => assert.equal(log.appendRuntimeEvent(events, e, 1000 + i).ok, true));
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(rebuilt.venue, 'qq');
  assert.equal(rebuilt.presence, 'AWAY');
  assert.equal(rebuilt.generation, 3, '三条有效事件 → generation=3');
  assert.ok(rebuilt.fields.activity.includes('便签'));
});

test('S5 重放确定性：同日志两次重建逐字一致', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  [
    { type: 'venue-enter', venue: 'qq', status: 'observed', dedupeKey: 'a' },
    { type: 'venue-enter', venue: 'home', status: 'observed', dedupeKey: 'b' }
  ].forEach((e, i) => log.appendRuntimeEvent(events, e, 1000 + i));
  assert.deepEqual(log.rebuildStateFromEvents(events), log.rebuildStateFromEvents(events));
});

test('S6 重复 dedupe_key 被吃掉：不重复写日志、不重复涨代次', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  const e = { type: 'venue-enter', venue: 'qq', status: 'observed', dedupeKey: 'dup-1' };
  assert.equal(log.appendRuntimeEvent(events, e, 1000).ok, true);
  const dup = log.appendRuntimeEvent(events, e, 1001);
  assert.equal(dup.ok, true);
  assert.equal(dup.changed, false, '重复投递 changed=false');
  assert.equal(log.readRuntimeEvents(events).length, 1, '日志只有一条');
  assert.equal(log.rebuildStateFromEvents(events).generation, 1, '重放只涨 1 代');
});

test('S7 inferred 不进注入文案（不写成事实句），重放时不改变 venue/presence', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'qq', status: 'observed', dedupeKey: 'a' }, 1000);
  log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'wechat', status: 'inferred', dedupeKey: 'b' }, 1001);
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(rebuilt.venue, 'qq', 'inferred 的 wechat 不得覆盖 observed 的 qq');
  assert.equal(rebuilt.generation, 1, 'inferred 不涨代次');
});

test('S8 坏行跳过不崩：坏行不影响好行重放', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'qq', status: 'observed', dedupeKey: 'a' }, 1000);
  fs.appendFileSync(events, '{bad json\n', 'utf8');
  log.appendRuntimeEvent(events, { type: 'activity', text: '写了便签', status: 'confirmed', dedupeKey: 'c' }, 1002);
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(rebuilt.venue, 'qq');
  assert.ok(rebuilt.fields.activity.includes('便签'));
  assert.equal(rebuilt.generation, 2, '坏行不计代');
});

test('S9 recordRuntimeEvent 双写：事件日志 + state.json 都落，且 state 是整段历史重放的结果', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events, state } = fresh();
  // 先写两条历史（不经 recordRuntimeEvent），制造"缓存丢失、只有日志"的场景。
  log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'qq', status: 'observed', dedupeKey: 'h1' }, 1000);
  log.appendRuntimeEvent(events, { type: 'activity', text: '写了便签', status: 'confirmed', dedupeKey: 'h2' }, 1001);
  // 第三条走 recordRuntimeEvent：它必须从整段日志重放还原，不能只 apply 当前一条。
  const r = log.recordRuntimeEvent(events, state, {
    type: 'presence-change', presence: 'AWAY', status: 'observed', source_ref: 'presence:x', writer: 'presence', dedupeKey: 'x'
  }, 1002);
  assert.equal(r.ok, true);
  assert.equal(log.readRuntimeEvents(events).length, 3, '事件日志有全部记录');
  const cached = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.equal(cached.venue, 'qq', 'state 缓存来自整段日志重放，不是只 apply 第三条');
  assert.ok(cached.fields.activity.includes('便签'), '历史 activity 必须被重放保留');
  assert.equal(cached.presence, 'AWAY');
  assert.equal(cached.generation, 3, '三条有效事件 → generation=3');
});

test('S10 事件日志独立文件：不动审计哈希链', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'runtime/runtime-event-log.mjs'), 'utf8');
  assert.ok(!/audit\.jsonl/.test(src), '事件日志模块不得碰审计哈希链文件');
  assert.ok(/runtime-events\.jsonl/.test(src), '必须使用独立的 runtime-events.jsonl');
});

test('S11 非法事件不写日志：未知 type / 缺 status 都拒', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  assert.equal(log.appendRuntimeEvent(events, { type: 'unknown', status: 'observed' }).ok, false);
  assert.equal(log.appendRuntimeEvent(events, { type: 'venue-enter', venue: 'qq' }).ok, false, '缺 status 拒绝');
  assert.equal(fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim() : '', '');
});

test('S12 生产接线：阶段1 写入口写 state 后旁路追加同一事件到日志', () => {
  if (!log || !bridge) assert.fail('模块不存在');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'runtime/runtime-event-bridge.mjs'), 'utf8');
  assert.ok(/appendRuntimeEvent|runtime-event-log/.test(src), '阶段1入口必须旁路追加事件日志');
  // 行为级：noteVenue 写 state 时，同目录的 runtime-events.jsonl 也记一条 observed。
  const { dir, events } = fresh();
  const stateFile = path.join(dir, 'shared-runtime-state.json');
  const r = bridge.noteVenue(stateFile, 'qq', { at: 1000, source: 'qq-message' });
  assert.equal(r.ok, true);
  const evs = fs.existsSync(events)
    ? fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  assert.ok(evs.length >= 1, '生产入口必须写事件日志（不是孤儿模块）');
  const ev = evs.find((e) => e.type === 'venue-enter' && e.venue === 'qq');
  assert.ok(ev, '日志必须有 venue-enter qq');
  assert.equal(ev.status, 'observed', '生产事件是真实观测');

  // 删掉 state.json 后能从日志重放还原 venue。
  fs.unlinkSync(stateFile);
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(rebuilt.venue, 'qq', '删 state 后从日志重放还原 venue');
});

// S13（2026-12-20）：动作失败回执必须同步落缓存，否则缓存永久落后重放。
// 现场：现网 state g24608 vs 重放 g24777，runtime-probe 每次都判 replay 故障——
// 真因是 noteActionFailed 只 appendRuntimeEvent、不写 state.json。
test('S13 动作失败回执同步落 state 缓存（缓存代次 = 重放代次）', async () => {
  const fb = await import('../src/action-feedback.mjs').catch(() => null);
  assert.ok(fb && typeof fb.noteActionFailed === 'function', 'action-feedback 模块必须存在');
  const { events, state } = fresh();
  fb.resetForTest();
  const r = fb.noteActionFailed({ action: '发消息', detail: '出口检查拦截：命中凭据', channel: 'group:10099', at: Date.now(), eventsFile: events, stateFile: state });
  assert.equal(r.ok, true, '落账必须成功');
  assert.equal(fs.existsSync(state), true, '必须写回 state 缓存（只追加日志 = 缓存落后）');
  const cached = JSON.parse(fs.readFileSync(state, 'utf8'));
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(cached.generation, rebuilt.generation, `缓存代次必须等于重放代次（缓存 ${cached.generation} / 重放 ${rebuilt.generation}）`);
  assert.equal(cached.venue, rebuilt.venue, 'venue 必须一致');
  assert.ok(cached.fields && cached.fields.lastActionFailure, '失败回执要出现在缓存字段里（她的手感）');
});

// S14（2026-12-20）：销账事件过去一直在静默失效。
// 现场：noteActionSucceeded 用 type:'action-succeeded'，但该 type 不在 VALID_TYPES 白名单，
// normalizeEvent 直接 return null → 事件没落日志、state 里的 lastActionFailure 永远清不掉，
// 她会一直以为自己没说出口、反复重发。判据：日志里真有这条事件 + 缓存里失败被清 + 代次一致。
test('S14 销账事件必须真落日志并清掉缓存里的失败回执', async () => {
  const fb = await import('../src/action-feedback.mjs').catch(() => null);
  assert.ok(fb && typeof fb.noteActionSucceeded === 'function', 'action-feedback 模块必须存在');
  const { events, state } = fresh();
  fb.resetForTest();
  const at = Date.now();
  fb.noteActionFailed({ action: '发消息', detail: '出口检查拦截', channel: 'group:10099', at, eventsFile: events, stateFile: state });
  const ok = fb.noteActionSucceeded({ channel: 'group:10099', key: 'group:10099', at: at + 1000, eventsFile: events, stateFile: state });
  assert.equal(ok.ok, true, '销账必须成功');
  const evs = fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(evs.some((e) => e.type === 'action-succeeded'), 'action-succeeded 必须真进事件日志（过去被白名单判 invalid 静默丢弃）');
  const cached = JSON.parse(fs.readFileSync(state, 'utf8'));
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(cached.generation, rebuilt.generation, `缓存代次必须等于重放代次（缓存 ${cached.generation} / 重放 ${rebuilt.generation}）`);
  assert.ok(!(cached.fields && cached.fields.lastActionFailure), '同一路的失败回执必须被清掉');
  assert.ok(cached.fields && cached.fields.lastActionSucceeded, '销账要留下痕迹（她自己记得这次真说出去了）');
});

// S15（2026-12-20）：断档事件同样只能「追加」，缓存永久落后一代。
// 现场：runtime-probe 报缓存 g24828 / 重放 g24829，差的正是 DSH 重启那次 outage——
// noteDshUp 走 appendRuntimeEvent，没写 state。这类「写事件不写缓存」的坑一次扫完：
// 写侧一律 recordRuntimeEvent，appendRuntimeEvent 只留给不参与投影的纯日志。
test('S15 断档事件必须同步落 state 缓存（缓存代次 = 重放代次）', async () => {
  const outage = await import('../src/dsh/dsh-outage.mjs').catch(() => null);
  assert.ok(outage && typeof outage.noteDshUp === 'function', 'dsh-outage 模块必须存在');
  const { events, state } = fresh();
  outage.resetForTest();
  const at = Date.now();
  const down = outage.noteDshDown(at - 60000);
  assert.ok(Number(down) > 0, '先记一次断档开始（noteDshDown 返回 downAt 时间戳）');
  const up = outage.noteDshUp(at, { eventsFile: events, stateFile: state, minMs: 1000 });
  assert.equal(up.ok, true, '断档够长要落账');
  assert.equal(fs.existsSync(state), true, '必须写回 state 缓存（只追加日志 = 缓存永久落后一代）');
  const cached = JSON.parse(fs.readFileSync(state, 'utf8'));
  const rebuilt = log.rebuildStateFromEvents(events);
  assert.equal(cached.generation, rebuilt.generation, `缓存代次必须等于重放代次（缓存 ${cached.generation} / 重放 ${rebuilt.generation}）`);
  assert.ok(cached.fields && cached.fields.lastOutage && cached.fields.lastOutage.ms >= 1000, '断档事实要落在缓存字段里');
});

// S16（2026-12-23）：追加走 fd+fsync 落盘，写完末行必须可被 JSON 解析、不含 NUL 空字节。
// 现场 #149：runtime-events.jsonl 出现全 NUL 损坏行导致缓存代次滞后重放。判据：写入路径
// 不抛、落盘行合法、无 NUL；崩撕裂末行由读侧跳过（S8 已锁）。
test('S16 追加落盘：末行可解析且无 NUL 空字节', () => {
  if (!log) assert.fail('runtime-event-log 模块不存在');
  const { events } = fresh();
  const r = log.appendRuntimeEvent(events, {
    type: 'activity', text: '落盘校验便签', status: 'observed', dedupeKey: 'fsync-1'
  }, 1000);
  assert.equal(r.ok, true, 'fd+fsync 追加不得抛错');
  const raw = fs.readFileSync(events, 'utf8');
  assert.equal(raw.includes('\0'), false, '落盘行不得含 NUL 空字节');
  const lines = raw.trim().split('\n');
  assert.equal(lines.length, 1);
  const e = JSON.parse(lines[0]);
  assert.equal(e.text, '落盘校验便签');
});
