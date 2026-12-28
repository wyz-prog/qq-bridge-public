// recon-prune 直测：删超期记录，保留新鲜/坏 JSON；at 缺失退回 mtime；dry-run 不真删。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneReconRecords } from './recon-prune.mjs';

const RECON = path.join('state', 'recon');

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-prune-'));
  fs.mkdirSync(path.join(root, RECON), { recursive: true });
  return root;
}

function put(root, name, record, mtime) {
  const dir = path.join(root, RECON);
  const p = path.join(dir, name);
  fs.writeFileSync(p, typeof record === 'string' ? record : JSON.stringify(record));
  if (mtime) fs.utimesSync(p, new Date(mtime), new Date(mtime));
}

test('删超期记录，保留新鲜记录', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 2 * 24 * 60 * 60_000; // 两天前 → 超 24h
  put(root, 'old-a.json', { at: new Date(old).toISOString(), files: ['x.mjs'] }, old);
  put(root, 'fresh-b.json', { at: new Date(now).toISOString(), files: ['y.mjs'] }, now);

  const res = pruneReconRecords({ root, now, retentionMs: 24 * 60 * 60_000 });
  assert.equal(res.removed, 1);
  assert.equal(res.kept, 1);
  assert.deepEqual(fs.readdirSync(path.join(root, RECON)), ['fresh-b.json']);
});

test('at 缺失/不可解析时退回文件 mtime 判龄', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 2 * 24 * 60 * 60_000;
  put(root, 'no-at.json', { files: ['x.mjs'] }, old);          // 无 at，退回 mtime
  put(root, 'bad-at.json', { at: 'not-a-date', files: ['y.mjs'] }, old);
  const res = pruneReconRecords({ root, now, retentionMs: 24 * 60 * 60_000 });
  assert.equal(res.removed, 2);
});

test('坏 JSON 跳过不删，计入 skipped', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 2 * 24 * 60 * 60_000;
  put(root, 'broken.json', '{ not json', old);
  const res = pruneReconRecords({ root, now, retentionMs: 24 * 60 * 60_000 });
  assert.equal(res.skipped, 1);
  assert.equal(res.removed, 0);
  assert.ok(fs.existsSync(path.join(root, RECON, 'broken.json')));
});

test('dry-run 只报候选，不真删', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 2 * 24 * 60 * 60_000;
  put(root, 'old.json', { at: new Date(old).toISOString() }, old);
  const res = pruneReconRecords({ root, now, retentionMs: 24 * 60 * 60_000, dryRun: true });
  assert.equal(res.removed, 1);
  assert.ok(fs.existsSync(path.join(root, RECON, 'old.json')));
});

test('目录不存在不算失败，返回 0', () => {
  const res = pruneReconRecords({ root: path.join(os.tmpdir(), 'no-such-' + Date.now()) });
  assert.deepEqual(res, { removed: 0, kept: 0, skipped: 0, stale: [] });
});
