// 2026-12-07：权限申请队列判据。
// 覆盖：拦下即登记、同一条去重、批准后按原规则放行、拒绝后不再重复问、
// 敏感根（家目录/Windows）不会被批准成授权根。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeAction } from '../src/autonomous/autonomous-exec-lib.js';
import { resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';
import { readQueue, decide, noteDenied, applyGrants, readNotify, shortId, findByShort } from '../src/autonomous/autonomous-permission-lib.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const stateDir = tmp('perm-state-');
const allowed = tmp('perm-allow-');
const outside = tmp('perm-out-');
const target = path.join(outside, 'note.md');

const cfg = resolvePolicyConfig({
  autonomous: { whitelist: { roots: [allowed], apps: [] }, sandbox: { mode: 'dedicated-account' } }
});
const executors = {
  write_playground: ({ target: t, intent }) => {
    fs.writeFileSync(t, String(intent.content || 'x'));
    return { target: t, meta: { bytes: 1 } };
  }
};
const run = (dir = stateDir) => executeAction({
  intent: { action: 'write_playground', target, content: 'hello', reason: '判据' },
  cfg, stateDir: dir, executors
});

test('P① 越界被拦下就登记一条申请，同一条只留一条并累加次数', () => {
  const r1 = run();
  assert.equal(r1.outcome, 'denied');
  run();
  const q = readQueue(stateDir);
  const list = Object.values(q.pending);
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 2);
  assert.equal(list[0].action, 'write_playground');
});

test('P② 批准后按原规则复检并放行，审计留 GRANT', () => {
  const q = readQueue(stateDir);
  const key = Object.keys(q.pending)[0];
  assert.equal(decide(stateDir, key, 'grant').ok, true);
  const r2 = run();
  assert.equal(r2.outcome, 'ok');
  assert.equal(fs.existsSync(target), true);
  const events = fs.readFileSync(path.join(stateDir, 'audit.jsonl'), 'utf8').trim().split('\n')
    .map((l) => JSON.parse(l).event);
  assert.ok(events.includes('GRANT'), '批准放行要有 GRANT 审计');
});

test('P③ 拒绝后同一条不再登记，执行仍被拦', () => {
  const dir = tmp('perm-state-reject-');
  noteDenied(dir, { action: 'read_file', target: path.join(outside, 'a.md') }, '越界', 1);
  const key = Object.keys(readQueue(dir).pending)[0];
  assert.equal(decide(dir, key, 'reject').ok, true);
  noteDenied(dir, { action: 'read_file', target: path.join(outside, 'a.md') }, '越界', 2);
  assert.equal(Object.keys(readQueue(dir).pending).length, 0);
  assert.equal(readQueue(dir).rejects.length, 1);
});

test('P④ 家目录/Windows 这类敏感根不会被批准成授权根', () => {
  const dir = tmp('perm-state-sensitive-');
  noteDenied(dir, { action: 'read_file', target: path.join(os.homedir(), 'secret.md') }, '越界', 1);
  const key = Object.keys(readQueue(dir).pending)[0];
  decide(dir, key, 'grant');
  const granted = applyGrants(cfg, dir, { action: 'read_file', target: path.join(os.homedir(), 'secret.md') });
  assert.equal(granted, null, '敏感根不扩权');
});

test('P⑥ 第一次拦下就写一条 QQ 待发通知，短号可反查', () => {
  const dir = tmp('perm-state-notify-');
  const intent = { action: 'read_file', target: path.join(outside, 'b.md') };
  noteDenied(dir, intent, '越界', 3);
  noteDenied(dir, intent, '越界', 4); // 同一条不再重复提醒
  const list = readNotify(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].short, shortId(list[0].key));
  const hit = findByShort(dir, list[0].short);
  assert.ok(hit);
  assert.equal(hit.key, list[0].key);
});

test('P⑤ 白名单内的动作不登记申请', () => {
  const dir = tmp('perm-state-ok-');
  const inside = path.join(allowed, 'ok.md');
  const r = executeAction({ intent: { action: 'write_playground', target: inside, content: 'x' }, cfg, stateDir: dir, executors });
  assert.equal(r.outcome, 'ok');
  assert.equal(Object.keys(readQueue(dir).pending).length, 0);
});
