// txn-index-sweep 直测：只删陈旧 txn- 孤儿，保留新索引、其它脚本产物与自身索引。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sweepStaleTxnIndexes, STALE_TXN_TTL_MS } from './txn-index-sweep.mjs';

function mkDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'txn-sweep-')); }

test('删陈旧 txn 索引与其 .lock，保留新索引和其它产物', () => {
  const dir = mkDir();
  const now = Date.now();
  const old = now - 20 * 60_000; // 20 分钟前 → 超阈值
  const touch = (name, mtime) => {
    fs.writeFileSync(path.join(dir, name), 'x');
    fs.utimesSync(path.join(dir, name), new Date(mtime), new Date(mtime));
  };
  touch('txn-111-1797933120140.index', old);          // 老孤儿 → 删
  touch('txn-111-1797933120140.index.lock', old);   // 老锁 → 删
  touch('txn-222-1797951676398.index', now);        // 新在途 → 保留
  touch('mine-cpu-guard.index', old);                // 别的脚本产物 → 保留
  touch('manual.idx', old);                          // 手工产物 → 保留

  const res = sweepStaleTxnIndexes({ dir, now, ttlMs: STALE_TXN_TTL_MS });
  assert.equal(res.removed, 2, '只删两个老 txn 孤儿');
  const left = fs.readdirSync(dir).sort();
  assert.deepEqual(left, ['manual.idx', 'mine-cpu-guard.index', 'txn-222-1797951676398.index'].sort());
});

test('selfFile 即便陈旧也跳过（本进程索引不被清扫）', () => {
  const dir = mkDir();
  const now = Date.now();
  const old = now - 20 * 60_000;
  const self = 'txn-333-1797951514754.index';
  fs.writeFileSync(path.join(dir, self), 'x');
  fs.utimesSync(path.join(dir, self), new Date(old), new Date(old));

  const res = sweepStaleTxnIndexes({ dir, now, ttlMs: STALE_TXN_TTL_MS, selfFile: self });
  assert.equal(res.removed, 0);
  assert.ok(fs.existsSync(path.join(dir, self)));
});

test('目录不存在不算失败，返回 0', () => {
  const res = sweepStaleTxnIndexes({ dir: path.join(os.tmpdir(), 'no-such-dir-' + Date.now()) });
  assert.deepEqual(res, { removed: 0 });
});
