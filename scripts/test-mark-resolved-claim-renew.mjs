// mark-resolved 认领续期直测：过期 claimed 不应挡住接手/续期；live claim 与结论状态重复仍跳过。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mark-resolved-claim-'));
const ledger = path.join(tmp, 'resolved.jsonl');
const node = process.execPath;
const cli = path.join(ROOT, 'scripts', 'mark-resolved.mjs');

const readEntries = () => fs.existsSync(ledger)
  ? fs.readFileSync(ledger, 'utf8').split('\n').filter((s) => s.trim()).map((s) => JSON.parse(s))
  : [];
const run = (args) => execFileSync(node, [cli, ...args], { cwd: ROOT, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, REVIEW_HOME: tmp } });

const SHA = 'probe1';
const FILE = 'probe-claim-renew.mjs';
const LINE = '12';
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 过期 claimed 可被接手重新认领（审查 e866015 / db5fded）─────────
{
  const past = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  fs.writeFileSync(ledger, JSON.stringify({
    at: past, sha: SHA, file: FILE, line: LINE, status: 'claimed', expiresAt: past, by: 'old',
  }) + '\n', 'utf8');

  run([`--sha=${SHA}`, `--file=${FILE}`, `--line=${LINE}`, '--status=claimed', '--note=接手过期认领']);
  const entries = readEntries();
  assert.equal(entries.length, 2, '过期旧 claim 不算重复，应追加新 claim');
  const fresh = entries[1];
  assert.equal(fresh.status, 'claimed');
  assert.ok(Date.parse(fresh.expiresAt) > Date.now(), '新 claim 的 expiresAt 落在未来');
  ok('过期 claimed 被接手：追加新记录，新 TTL 生效');
}

// ── 2. 未过期 claim 同粒度再认领仍跳过（别重复占坑）─────────────────
{
  const before = readEntries().length;
  run([`--sha=${SHA}`, `--file=${FILE}`, `--line=${LINE}`, '--status=claimed']);
  assert.equal(readEntries().length, before, 'live claim 重复登记应跳过，不追加');
  ok('live claim 同粒度重复 → 跳过');
}

// ── 3. 结论状态（fixed）重复登记仍只追加一条 ──────────────────────────
{
  const before = readEntries().length;
  run([`--sha=${SHA}`, `--file=${FILE}`, `--line=${LINE}`, '--status=fixed', '--note=已修']);
  assert.equal(readEntries().length, before + 1, '首次 fixed 追加一条');
  run([`--sha=${SHA}`, `--file=${FILE}`, `--line=${LINE}`, '--status=fixed']);
  assert.equal(readEntries().length, before + 1, 'fixed 重复登记应跳过');
  ok('fixed 结论重复 → 跳过');
}

console.log(`\nmark-resolved claim 续期：${n} 条断言通过`);
