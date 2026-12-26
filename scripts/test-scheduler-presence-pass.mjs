// 调度器 presence 透传判据：在场判定必须原样传给 A2Runner，不许写死 AWAY。
// 背景：scheduler.mjs 第100行原写死 { state:'AWAY', idleMs:30min }，
// 导致判定在场(PRESENT/只许安静)但执行器收到 AWAY(许可侵入)——门控被绕过，
// 审计 tier 记成 deep、reason 用离场文案。2026-12-06 修复。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');

test('S① 调度器不再把 presence 写死成 AWAY', () => {
  assert.ok(!/runOnce\(\{[^}]*state:\s*['"]AWAY['"]/.test(SRC),
    'runOnce 的 presence 不得写死 AWAY');
});

test('S② 调度器把心跳判定的 presence 状态传给执行器', () => {
  assert.match(SRC, /runOnce\(\{[^}]*presence:\s*\{\s*state:\s*presence\b/,
    'presence.state 必须来自心跳判定变量 presence');
});

test('S③ 空闲毫秒用真实 pv.idleMs 而非写死 30min', () => {
  assert.ok(!/runOnce\(\{[^}]*idleMs:\s*30\s*\*\s*60000/.test(SRC),
    'idleMs 不得写死 30min（会让在场也拿到 deep 许可）');
  assert.match(SRC, /runOnce\(\{[^}]*idleMs:\s*pv\.idleMs/,
    'idleMs 必须来自真实采样 pv.idleMs');
});
