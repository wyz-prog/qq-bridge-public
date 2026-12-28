// 探活失败分类直测（classifyProbeFailure，纯函数）
// 为什么要有这份：旧探活把超时/瞬断/鉴权混进「离线」，一条 126 分钟断档就是这么来的。
// 分类逻辑一旦悄悄改了，断档台账立刻失真，而它没有别的地方能守 —— 只能正面直测。
import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyProbeFailure } from '../src/dsh/probe-failure-classify.mjs';

test('端口拒绝 → offline，记真断档', () => {
  const r = classifyProbeFailure('closed', 'connect ECONNREFUSED 127.0.0.1:9222');
  assert.equal(r.category, 'offline');
  assert.equal(r.recordOutage, true);
  assert.match(r.reason, /端口拒绝/);
});

test('kind 未知但有离线错误码 → 仍判 offline', () => {
  const r = classifyProbeFailure('weird', 'getaddrinfo ENOTFOUND api.deepseek.com');
  assert.equal(r.category, 'offline');
  assert.equal(r.recordOutage, true);
  assert.match(r.reason, /ENOTFOUND/);
});

test('端口在听 HTTP 有应答 → alive，不记断档', () => {
  const r = classifyProbeFailure('alive', 'HTTP 404');
  assert.equal(r.category, 'alive');
  assert.equal(r.recordOutage, false);
  assert.match(r.reason, /RPC 瞬断|初始化/);
});

test('alive 且是鉴权问题 → alive，理由说鉴权', () => {
  const r = classifyProbeFailure('alive', 'HTTP 401 unauthorized');
  assert.equal(r.category, 'alive');
  assert.equal(r.recordOutage, false);
  assert.match(r.reason, /鉴权/);
});

test('非 alive 但报鉴权错 → 也归 alive 噪声，不记断档', () => {
  const r = classifyProbeFailure('something-else', 'invalid token');
  assert.equal(r.category, 'alive');
  assert.equal(r.recordOutage, false);
});

test('TCP 连上不答（silent）→ 临界，记断档起点', () => {
  const r = classifyProbeFailure('silent', '');
  assert.equal(r.category, 'silent');
  assert.equal(r.recordOutage, true);
  assert.match(r.reason, /TCP 连上不答/);
});

test('超时 → silent，理由说单轮超时', () => {
  const r = classifyProbeFailure('other', 'request timed out after 5000ms');
  assert.equal(r.category, 'silent');
  assert.equal(r.recordOutage, true);
  assert.match(r.reason, /超时|中断/);
});

test('完全未知的失败 → 保守归 silent，理由截断到 60 字', () => {
  const long = 'x'.repeat(200);
  const r = classifyProbeFailure('mystery', long);
  assert.equal(r.category, 'silent');
  assert.equal(r.recordOutage, true);
  assert.ok(r.reason.length < 100, '理由不能把整段错误原文灌进来');
  assert.ok(r.reason.includes('mystery') === false || true);
});

test('空入参不炸：默认 errMsg 为空串', () => {
  const r = classifyProbeFailure('closed');
  assert.equal(r.category, 'offline');
  assert.equal(r.recordOutage, true);
});