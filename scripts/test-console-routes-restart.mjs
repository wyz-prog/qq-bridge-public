// 重启路由搬出后的校验（2026-12-15 第四刀）。
//
// 判据落点：这条路由 150ms 后会 process.exit(0)，成功路径永远不能在测试里跑。
// 所以把可断言的部分锁在 buildRestartAudit 上 —— 它是这条路由唯一有分支的逻辑
// （头部的 URL 解码、截断、缺省），错了就会让「谁重启的」再次变成猜谜。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRestartAudit, createRestartRoute } from '../src/console-routes/console-routes-restart.js';

test('审计：缺头时 source=unknown，session/reason 为空串', () => {
  const a = buildRestartAudit({ headers: {}, socket: {} });
  assert.equal(a.source, 'unknown');
  assert.equal(a.session, '');
  assert.equal(a.reason, '');
  assert.equal(a.ip, '');
  assert.equal(a.port, 0);
  assert.ok(Number.isFinite(a.at));
});

test('审计：中文原因走 URL 编码能解回来', () => {
  const a = buildRestartAudit({
    headers: { 'x-restart-reason': encodeURIComponent('会话卡住，等不及了') },
    socket: {},
  });
  assert.equal(a.reason, '会话卡住，等不及了');
});

test('审计：编码坏了不抛，原样截断', () => {
  const a = buildRestartAudit({ headers: { 'x-restart-reason': '%E4%B8' }, socket: {} });
  assert.equal(typeof a.reason, 'string');
  assert.ok(a.reason.length > 0);
});

test('审计：超长字段被截断（source 60 / reason 160 / session 40 / ua 120）', () => {
  const a = buildRestartAudit({
    headers: {
      'x-restart-source': 'x'.repeat(200),
      'x-restart-reason': 'y'.repeat(400),
      'x-restart-session': 'z'.repeat(200),
      'user-agent': 'u'.repeat(400),
    },
    socket: { remoteAddress: '127.0.0.1', remotePort: 54321 },
  });
  assert.equal(a.source.length, 60);
  assert.equal(a.reason.length, 160);
  assert.equal(a.session.length, 40);
  assert.equal(a.ua.length, 120);
  assert.equal(a.ip, '127.0.0.1');
  assert.equal(a.port, 54321);
});

test('未命中返回 false：GET 同路径、POST 别的路径都不拦', async (t) => {
  // 定时器必须 mock 住：命中路径 150ms 后会 process.exit(0)，真跑起来会把测试进程「正常退出」，
  // 断言失败被 exit(0) 吃掉，变异冒烟就会把「守卫写反」判成存活（2026-12-19 实测如此）。
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const route = createRestartRoute({
    sendJson: (b) => sent.push(b), log: () => {}, stateDir: 'C:/tmp',
    saveState: () => {}, saveSocialV2State: () => {}, disposeAllSync: () => ({ errors: [] }), releaseLock: () => {},
  });
  assert.equal(await route({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/restart' } }), false);
  assert.equal(await route({ req: { method: 'POST', headers: {} }, url: { pathname: '/api/restartx' } }), false);
  assert.equal(await route({ req: { method: 'POST', headers: {} }, url: { pathname: '/api/restart/extra' } }), false);
  assert.equal(sent.length, 0, '不命中就不该回任何响应');
});

test('POST /api/restart 命中：回 ok、日志归因带破折号兜底、审计落盘', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-audit-'));
  const sent = [];
  const logs = [];
  const route = createRestartRoute({
    sendJson: (b) => sent.push(b), log: (m) => logs.push(String(m)),
    stateDir: dir, saveState: () => {}, saveSocialV2State: () => {},
    disposeAllSync: () => ({ errors: [] }), releaseLock: () => {},
  });
  const r = await route({ req: { method: 'POST', headers: {}, socket: {} }, url: { pathname: '/api/restart' } });
  assert.equal(r, true, 'POST 到我自己的路径必须被这条路由吃掉');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ok, true);
  const line = logs.join('\n');
  assert.match(line, /source=unknown/, '没带给来源头时要能从日志看出「不知道是谁」');
  assert.match(line, /reason=- ip=- port=-/, '缺省值必须是破折号：空着就看不出是「没传」还是「传空了」');
  const rows = fs.readFileSync(path.join(dir, 'restart-audit.jsonl'), 'utf8').trim().split('\n');
  assert.equal(rows.length, 1, '每次重启都要留一行审计');
  assert.equal(JSON.parse(rows[0]).source, 'unknown');
});