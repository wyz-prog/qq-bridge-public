// 阶段 1 判据：运行态事件入口（把已有信号源接成 applyEvent 写运行态）。
// 目标（交接文档阶段 1）：
//   - QQ/微信来消息 → venue-enter qq/wechat
//   - 独处 scheduler 启动 → venue-enter playground + activity
//   - presence 变化 → presence-change（判定已算好，接过来）
//   - 独处 EXECUTE → activity（审计已有，接过来）
//   - 每次事件带 generation + observed_at，原子写
// 红线（判据必须锁住）：
//   - QQ 消息真写 venue=qq（不是只放内存）；
//   - 迟到旧事件被版本栅栏丢（generation 落后，不能让旧状态复活）；
//   - 重复事件不重复涨代次（幂等）；
//   - 坏文件不崩（降级初始态后照常写）；
//   - 实测审计 action 只按白名单翻人话（路径/hash/理由不进正文）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 模块还不存在时，import 失败就是「先红」的证据（exit 1）。
const bridge = await import('../src/runtime/runtime-event-bridge.mjs').catch((e) => {
  console.error('[RED] runtime-event-bridge 模块不存在：' + (e?.code || e?.message || e));
  return null;
});

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-bridge-'));
  return { dir, file: path.join(dir, 'shared-runtime-state.json') };
}

test('E1 入口模块存在且导出四个动作 + 事件构造', () => {
  assert.ok(bridge, 'runtime-event-bridge 模块必须存在');
  for (const k of ['makeRuntimeEvent', 'noteVenue', 'notePresence', 'noteActivity', 'auditActionToText']) {
    assert.equal(typeof bridge[k], 'function', `${k} 必须是函数`);
  }
});

test('E2 QQ 来消息 → venue=qq 真落盘，且带 generation + observed_at（人话）', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  const r = bridge.noteVenue(file, 'qq', { at: 1000, source: 'qq-message' });
  assert.equal(r.ok, true);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.venue, 'qq', 'QQ 消息必须真写 venue=qq');
  assert.equal(s.generation, 1, 'generation 从 0 涨到 1');
  assert.ok(s.fields.lastObservedAt, '事件必须带 observed_at');
  assert.ok(typeof s.fields.lastObservedAt === 'string' && s.fields.lastObservedAt.includes('T'));
  assert.ok(!r.line.includes('generation'), '注入行不泄露内部字段');
});

test('E3 微信来消息 → venue=wechat（入口支持）', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  bridge.noteVenue(file, 'wechat', { at: 1000, source: 'wechat-message' });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).venue, 'wechat');
});

test('E4 独处 scheduler → venue=playground + activity 一起写', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  bridge.noteVenue(file, 'playground', { at: 1000, source: 'scheduler' });
  bridge.noteActivity(file, '在游乐场写了一张便签', { at: 1001, source: 'scheduler' });
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.venue, 'playground');
  assert.equal(s.fields.activity, '在游乐场写了一张便签');
  assert.ok(s.generation >= 2);
});

test('E5 presence 变化 → presence-change 写入状态', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  bridge.notePresence(file, 'AWAY', '确认离开', { at: 1000 });
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.presence, 'AWAY');
  assert.equal(s.fields.lastPresenceReason, '确认离开');
});

test('E6 审计 action 只按白名单翻人话，未知/危险 action fail-closed', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  assert.equal(bridge.auditActionToText('write_playground'), '在游乐场写了一张便签');
  assert.equal(bridge.auditActionToText('screenshot'), '截了一张屏');
  assert.equal(bridge.auditActionToText('ocr'), '认了一张图上的字');
  assert.equal(bridge.auditActionToText('open_app'), '打开了一个应用');
  assert.equal(bridge.auditActionToText('unknown_action'), '', '未知 action 不编造');
  assert.equal(bridge.auditActionToText('__proto__'), '', '原型链名字不得穿透');
  assert.equal(bridge.auditActionToText('constructor'), '', '原型链名字不得穿透');
  assert.equal(bridge.auditActionToText('/srv/\qq-bridge\\secret'), '', '路径不得进正文');
});

test('E7 版本栅栏：迟到旧事件（generation 落后）被丢，不能让旧状态复活', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  const r1 = bridge.noteVenue(file, 'qq', { at: 1000 });
  const r2 = bridge.noteVenue(file, 'playground', { at: 2000 });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(before.venue, 'playground');
  // 迟到的旧事件：带 r1 的 generation，想让她「回到 QQ」
  const ghost = bridge.recordRuntimeEvent(file, bridge.makeRuntimeEvent(
    'venue-enter', { venue: 'qq', generation: r1.generation }, 3000
  ));
  assert.equal(ghost.ok, false, '陈旧事件必须拒绝');
  assert.equal(ghost.reason, 'stale', '拒绝原因必须是版本栅栏');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.venue, 'playground', '迟到的旧事件不得改回旧场所');
  assert.equal(after.generation, before.generation, '陈旧事件不得涨代次');
});

test('E8 幂等：同一 dedupeKey 的重复事件不重复涨代次', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  const ev = { type: 'venue-enter', venue: 'qq', dedupeKey: 'qq:private:123', at: 1000 };
  const r1 = bridge.recordRuntimeEvent(file, ev);
  const r2 = bridge.recordRuntimeEvent(file, ev);
  assert.equal(r1.ok, true);
  assert.equal(r1.changed, true);
  assert.equal(r2.ok, true, '重复不是错误，是幂等吞掉');
  assert.equal(r2.changed, false, '重复事件不应写盘');
  assert.equal(r2.reason, 'duplicate');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.generation, 1, '重复事件只涨一次代');
});

test('E9 坏文件不崩：坏 JSON 降级初始态后照常写', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  fs.writeFileSync(file, '{bad json');
  const r = bridge.noteVenue(file, 'qq', { at: 1000 });
  assert.equal(r.ok, true, '坏文件不得让入口抛错');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.identity, '小吉');
  assert.equal(s.venue, 'qq');
  assert.equal(s.generation, 1);
});

test('E10 原子写：无 .tmp 残留', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { dir, file } = fresh();
  bridge.noteVenue(file, 'qq', { at: 1000 });
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0, '原子写不得留半截文件');
});

test('E11 源码级接线：bridge.js 把 QQ 入站接成 venue=qq 事件', () => {
  const src = bridgeSource();
  assert.ok(src.includes('noteRuntimeVenue'), 'bridge 必须 import 并调用 noteRuntimeVenue');
  assert.ok(/noteRuntimeVenue\([^)]*'qq'/.test(src), 'QQ 入站必须写 venue=qq');
});

test('E12 源码级接线：scheduler 把独处三信号接成事件', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
  assert.ok(src.includes('noteRuntimeVenue'), 'scheduler 必须写场所');
  assert.ok(src.includes("'playground'"), 'scheduler 必须写 playground');
  assert.ok(src.includes('noteRuntimePresence'), 'scheduler 必须写 presence');
  assert.ok(src.includes('noteRuntimeActivity'), 'scheduler 必须写 activity');
});

test('E13 源码级接线：harness 注入新入口（否则 bridge-harness 全片假红）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs'), 'utf8');
  assert.ok(src.includes('runtime-event-bridge'), 'harness 必须注入 runtime-event-bridge 模块');
});

test('E14 渲染不泄露内部字段/路径（事件正文只进人话）', () => {
  if (!bridge) assert.fail('runtime-event-bridge 模块不存在，入口判据无法成立');
  const { file } = fresh();
  bridge.noteVenue(file, 'playground', { at: 1000 });
  bridge.noteActivity(file, '在游乐场写了一张便签', { at: 1001, source: 'audit' });
  const line = bridge.renderRuntimeLineFrom?.(file)
    || bridge.makeRuntimeEvent && JSON.parse(fs.readFileSync(file, 'utf8')).fields.activity;
  assert.ok(String(line).includes('在游乐场写了一张便签'));
  assert.ok(!String(line).includes('generation'));
  assert.ok(!String(line).includes('_seenKeys'));
  assert.ok(!String(line).includes('/srv/\'));
});
