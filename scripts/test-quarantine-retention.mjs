// quarantine-retention 直测：超期隔离目录回收，新鲜/非隔离目录保留；dry-run 不真删；反向注入不误伤。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneQuarantineDirs, parseQuarantineStamp } from './quarantine-retention.mjs';

const STATE = path.join('state');
const DAY = 86400_000;

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quarantine-ret-'));
  fs.mkdirSync(path.join(root, STATE), { recursive: true });
  return root;
}

function mkDir(root, name, mtime) {
  const full = path.join(root, STATE, name);
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, 'session-x.json'), '{}');
  if (mtime) fs.utimesSync(full, new Date(mtime), new Date(mtime));
  return full;
}

test('目录名时间戳可解析', () => {
  assert.ok(typeof parseQuarantineStamp('projcache-hidden-2026-12-08T13-24-08') === 'number');
  assert.ok(typeof parseQuarantineStamp('projcache-quarantine-2026-12-08T13-12-18') === 'number');
  assert.equal(parseQuarantineStamp('state'), null);
});

test('超期 hidden/quarantine 目录被回收，新鲜保留', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  mkDir(root, 'projcache-hidden-2026-12-02T00-00-00', old);
  mkDir(root, 'projcache-quarantine-2026-12-02T00-00-00', old);
  mkDir(root, 'projcache-hidden-2026-12-21T00-00-00', now);

  const res = pruneQuarantineDirs({ root, now, retentionMs: 14 * DAY, dryRun: false });
  assert.equal(res.expired, 2);
  assert.equal(res.kept, 1);
  const left = fs.readdirSync(path.join(root, STATE));
  assert.deepEqual(left, ['projcache-hidden-2026-12-21T00-00-00']);
});

test('非隔离普通目录一律不碰（反向注入）', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  mkDir(root, 'worktrees', old);
  mkDir(root, 'tmp', old);
  const res = pruneQuarantineDirs({ root, now, retentionMs: 14 * DAY, dryRun: false });
  assert.equal(res.expired, 0);
  assert.equal(res.skipped, 0);
  assert.ok(fs.existsSync(path.join(root, STATE, 'worktrees')));
});

test('目录名解析失败时退回 mtime 判龄', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  mkDir(root, 'projcache-hidden-not-a-stamp', old);
  const res = pruneQuarantineDirs({ root, now, retentionMs: 14 * DAY, dryRun: false });
  assert.equal(res.expired, 1);
});

test('dry-run 只报候选，不真删', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  mkDir(root, 'projcache-hidden-2026-12-02T00-00-00', old);
  const res = pruneQuarantineDirs({ root, now, retentionMs: 14 * DAY, dryRun: true });
  assert.equal(res.expired, 1);
  assert.ok(fs.existsSync(path.join(root, STATE, 'projcache-hidden-2026-12-02T00-00-00')));
});

test('state 目录不存在不算失败', () => {
  const res = pruneQuarantineDirs({ root: path.join(os.tmpdir(), 'no-such-' + Date.now()) });
  assert.equal(res.expired, 0);
  assert.equal(res.kept, 0);
});
