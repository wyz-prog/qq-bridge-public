// src-evidence-retention 直测：按 base 留版 + 超龄双闸；新鲜多余版保留；坏命名保留；dry-run 不真删。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneEvidenceDir, evidenceBase } from './src-evidence-retention.mjs';

const DAY = 86400_000;

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-ret-'));
  fs.mkdirSync(path.join(root, 'state', 'src-snapshots'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'src-violations'), { recursive: true });
  return root;
}

function put(root, dir, base, stamp, mtime) {
  const p = path.join(root, 'state', dir, `${base}.${stamp}.js`);
  fs.writeFileSync(p, '// x');
  fs.utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
}

test('base 解析正确，坏命名返回 null', () => {
  assert.equal(evidenceBase('absence-note.js.20261214-132559-179.js'), 'absence-note.js');
  assert.equal(evidenceBase('affinity-axes.js.20261214-125915-90.js'), 'affinity-axes.js');
  assert.equal(evidenceBase('affinity-axis-selfeval.js.20261214-125827-5.js'), 'affinity-axis-selfeval.js');
  assert.equal(evidenceBase('plain.js'), null);
});

test('快照留 5 版；第 6 版超龄才删，新鲜多余版保留', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  const fresh = now;
  // base-a：6 版，前 5 旧 1 新 → 超龄的第 6 版删不掉（那版是新鲜的）；造 6 个旧版
  for (let i = 0; i < 6; i++) put(root, 'src-snapshots', 'a.js', `20261202-000000-00${i}`, old - i * 1000);
  // base-b：6 版全新鲜 → 全留
  for (let i = 0; i < 6; i++) put(root, 'src-snapshots', 'b.js', `20261222-000000-00${i}`, fresh);

  const res = pruneEvidenceDir({ root, dir: 'src-snapshots', keep: 5, retentionMs: 14 * DAY, now, dryRun: false });
  assert.equal(res.evicted, 1); // 只删 base-a 最旧那版
  const left = fs.readdirSync(path.join(root, 'state', 'src-snapshots'));
  assert.equal(left.filter((n) => n.startsWith('a.js.')).length, 5);
  assert.equal(left.filter((n) => n.startsWith('b.js.')).length, 6);
});

test('违规取证留 3 版', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  for (let i = 0; i < 5; i++) put(root, 'src-violations', 'v.js', `20261202-000000-00${i}`, old - i * 1000);
  const res = pruneEvidenceDir({ root, dir: 'src-violations', keep: 3, retentionMs: 14 * DAY, now, dryRun: false });
  assert.equal(res.evicted, 2);
  assert.equal(fs.readdirSync(path.join(root, 'state', 'src-violations')).length, 3);
});

test('解析不出 base 的文件保留，计入 skipped', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  const p = path.join(root, 'state', 'src-violations', 'plain.js');
  fs.writeFileSync(p, '// x');
  fs.utimesSync(p, new Date(old), new Date(old));
  const res = pruneEvidenceDir({ root, dir: 'src-violations', keep: 3, retentionMs: 14 * DAY, now, dryRun: false });
  assert.equal(res.skipped, 1);
  assert.ok(fs.existsSync(p));
});

test('dry-run 只报候选，不真删', () => {
  const root = mkRoot();
  const now = Date.now();
  const old = now - 20 * DAY;
  for (let i = 0; i < 6; i++) put(root, 'src-snapshots', 'a.js', `20261202-000000-00${i}`, old - i * 1000);
  const res = pruneEvidenceDir({ root, dir: 'src-snapshots', keep: 5, retentionMs: 14 * DAY, now, dryRun: true });
  assert.equal(res.evicted, 1);
  assert.equal(fs.readdirSync(path.join(root, 'state', 'src-snapshots')).length, 6);
});

test('快照纯按版数：ageGate=false 时新鲜多余版也回收', () => {
  const root = mkRoot();
  const now = Date.now();
  const fresh = now;
  for (let i = 0; i < 6; i++) put(root, 'src-snapshots', 'c.js', `20261222-000000-00${i}`, fresh);
  const res = pruneEvidenceDir({ root, dir: 'src-snapshots', keep: 5, retentionMs: 14 * DAY, now, ageGate: false, dryRun: false });
  assert.equal(res.evicted, 1);
  assert.equal(fs.readdirSync(path.join(root, 'state', 'src-snapshots')).length, 5);
});

test('目录不存在不算失败', () => {
  const res = pruneEvidenceDir({ root: path.join(os.tmpdir(), 'no-such-' + Date.now()), dir: 'src-snapshots', keep: 5, retentionMs: 14 * DAY });
  assert.equal(res.evicted, 0);
});
