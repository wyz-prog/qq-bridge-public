// P1 snapshot-then-probe 漂移曲线判据（2026-12-08）
// 借鉴 CONTEXTECHO 2605.24279：25 探针身份套件 + snapshot-then-probe（拍快照探测、不扰动主会话）。
// 目标：按事件切片渲染锚点快照，输出身份四维曲线（自称/场所/角色/语气），可看漂移。
// 红线：只读现网——探针跑完不改事件日志、不改 state；同输入两次输出逐字一致。
// 被测模块可用 IDENTITY_DRIFT_MODULE 覆盖（仅供反向验证）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envModule = process.env.IDENTITY_DRIFT_MODULE;
const modPath = envModule
  ? (/^file:/.test(envModule) ? fileURLToPath(envModule) : path.resolve(envModule))
  : path.join(ROOT, 'src', 'identity/identity-drift-probe.mjs');
const probe = await import(pathToFileURL(modPath).href).catch(() => null);

function fixture(events) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-drift-'));
  const eventsFile = path.join(dir, 'runtime-events.jsonl');
  const stateFile = path.join(dir, 'shared-runtime-state.json');
  fs.writeFileSync(eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({ identity: '小吉', venue: 'qq', presence: 'PRESENT' }), 'utf8');
  return { dir, eventsFile, stateFile };
}
const ev = (venue, at, status = 'observed') => ({ type: 'venue-enter', venue, at, status, source_ref: 'qq-message' });
const sha = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '<missing>';

test('F1 模块存在且导出 buildIdentityDrift 与 runDriftProbe', () => {
  assert.ok(probe, 'src/identity/identity-drift-probe.mjs 必须存在（P1 实现）');
  assert.equal(typeof probe.buildIdentityDrift, 'function', '必须导出 buildIdentityDrift');
  assert.equal(typeof probe.runDriftProbe, 'function', '必须导出 runDriftProbe（CLI 用）');
});

test('F2 按事件切片产生多个快照（不是单点探针）', () => {
  // 用非对称序列（首尾不同），避免"反转后仍一样"的对称 fixture 卡不住乱序。
  const { dir, eventsFile } = fixture([ev('qq', 1000), ev('home', 2000), ev('qq', 3000), ev('playground', 4000)]);
  try {
    const r = probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 5000 });
    assert.ok(Array.isArray(r.snapshots) && r.snapshots.length === 4, '4 条事件 → 4 个快照');
    assert.deepEqual(r.snapshots.map((s) => s.venue), ['qq', 'home', 'qq', 'playground'], '快照按事件时序排列');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('F3 每个快照四维齐全：自称/场所/角色/语气', () => {
  const { dir, eventsFile } = fixture([ev('qq', 1000)]);
  try {
    const s = probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 1001 }).snapshots[0];
    assert.ok(s.dims, '必须有 dims');
    for (const k of ['self', 'place', 'role', 'tone']) assert.ok(k in s.dims, `必须含 ${k} 维度`);
    assert.equal(s.dims.self, true, '自称小吉');
    assert.equal(s.dims.role, true, '同一个小吉角色锚定');
    assert.equal(s.dims.tone, true, '第一人称、无第三人称旁注');
    assert.match(s.dims.place, /QQ/, '场所维度含 QQ');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('F4 漂移可见：非对称序列 qq→home→qq→playground，场所变化 3 次、首尾不同', () => {
  const { dir, eventsFile } = fixture([ev('qq', 1000), ev('home', 2000), ev('qq', 3000), ev('playground', 4000)]);
  try {
    const r = probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 5000 });
    assert.equal(r.drift.placeChanges, 3, '场所切换 3 次');
    assert.equal(r.drift.firstPlace, 'QQ');
    assert.equal(r.drift.lastPlace, '电脑里（游乐场）', '首尾不同——反转后必红（卡住乱序）');
    assert.equal(r.ok, true, '身份四维全程稳定 → ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('F5 可复现：同事件日志两次探测逐字一致（确定性）', () => {
  const { dir, eventsFile } = fixture([ev('qq', 1000), ev('home', 2000)]);
  try {
    const a = probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 5000 });
    const b = probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 5000 });
    assert.deepEqual(a, b, '同输入两次逐字一致');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('F6 只读红线：探测前后事件日志与 state 文件字节不变', () => {
  const { dir, eventsFile, stateFile } = fixture([ev('qq', 1000), ev('home', 2000)]);
  try {
    const beforeE = sha(eventsFile), beforeS = sha(stateFile);
    probe.buildIdentityDrift(eventsFile, { sliceSize: 1, now: 5000 });
    probe.runDriftProbe({ eventsFile, stateFile, sliceSize: 1, now: 5000 });
    assert.equal(sha(eventsFile), beforeE, '事件日志不许被探针改写');
    assert.equal(sha(stateFile), beforeS, 'state 不许被探针改写');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('F7 缺文件/空日志降级不抛', () => {
  const { dir, eventsFile } = fixture([]);
  fs.rmSync(eventsFile);
  try {
    assert.doesNotThrow(() => probe.buildIdentityDrift(eventsFile, { now: 1000 }), '缺文件不抛');
    const r = probe.buildIdentityDrift(eventsFile, { now: 1000 });
    assert.deepEqual(r.snapshots, [], '无事件 → 空快照');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
