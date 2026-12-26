#!/usr/bin/env node
// lease-prune 独立命令 + 可复用模块的判据测试（2026-12-18）
//   ① 默认 fail-closed：只清"锚点已死"的；活会话/无 sid 旧单只报告
//   ② --dry-run：只报不删、不调 release
//   ③ --older-than：操作员通道，按年龄清并按 id 精确剔除（同 sid 新租约保留）
//   ④ --json：给别的脚本消费的机器可读结果
//   ⑤ 模块复用：pruneLeases({releaseFn, out}) 可注入、返回结构化结果
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { procStart } from './session-identity.mjs';
import { pruneLeases } from './lease-prune.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'lease-prune.mjs');
let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-prune-'));
const fakeCoord = path.join(tmp, 'fake-coord.mjs');
const probe = path.join(tmp, 'calls.log');
fs.writeFileSync(fakeCoord, `import fs from 'node:fs';\nfs.appendFileSync(process.env.PROBE_LOG, process.argv.slice(2).join(' ') + '\\n');\n`);
const root = path.join(tmp, 'repo');
const sessDir = path.join(root, 'state', 'lease-sessions');
fs.mkdirSync(sessDir, { recursive: true });

const deadSid = 'loc-999999-0-dead';
const liveSid = `loc-${process.pid}-${procStart(process.pid) || '0'}-live`;
const oldSid = 'loc-888888-0-old';
fs.writeFileSync(path.join(sessDir, `${deadSid}.json`), JSON.stringify({ sid: deadSid, anchorPid: 999999, anchorStart: '', ws: 'w' }));
fs.writeFileSync(path.join(sessDir, `${liveSid}.json`), JSON.stringify({ sid: liveSid, anchorPid: process.pid, anchorStart: procStart(process.pid), ws: 'w' }));
fs.writeFileSync(path.join(sessDir, `${oldSid}.json`), JSON.stringify({ sid: oldSid, anchorPid: 999999, anchorStart: '', ws: 'w' }));

const iso = (min) => new Date(Date.now() - min * 60000).toISOString();
const ledger = path.join(tmp, 'leases.json');
const writeLedger = () => fs.writeFileSync(ledger, JSON.stringify({ version: 1, leases: [
  { id: 'L1', ws: 'w', sid: deadSid, desc: `死会话 #sid=${deadSid}`, files: ['a.mjs'], heartbeatAt: iso(1) },
  { id: 'L2', ws: 'w', sid: liveSid, desc: `活会话 #sid=${liveSid}`, files: ['b.mjs'], heartbeatAt: iso(3 * 60) },
  { id: 'L3', ws: 'w', desc: '旧租约无 sid', files: ['c.mjs'], heartbeatAt: iso(3 * 60) },
] }, null, 2));
writeLedger();

const run = (args) => {
  try { fs.rmSync(probe, { force: true }); } catch { /* 不存在 */ }
  const r = spawnSync(process.execPath, [CLI, '--root', root, '--ledger', ledger, ...args], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, COORD_CLI: fakeCoord, PROBE_LOG: probe, COORD_EVENTS: path.join(tmp, 'events.log') },
  });
  let calls = '';
  try { calls = fs.readFileSync(probe, 'utf8').trim(); } catch { /* 没调用 */ }
  return { ...r, calls };
};

try {
  // ① 默认口径
  const a = run([]);
  ok('默认只清锚点已死的', a.status === 0 && a.calls === `release --owner ${deadSid}`, a.calls);
  ok('活会话/无 sid 旧单只报告', /锚点 .* 存活/.test(a.stdout) && /台账无 sid/.test(a.stdout), a.stdout.slice(-300));

  // ② dry-run
  writeLedger();
  const b = run(['--dry-run']);
  ok('--dry-run 不调 release', b.status === 0 && b.calls === '' && /可清/.test(b.stdout), `${b.calls} ${b.stdout.slice(-200)}`);

  // ③ 操作员通道：按年龄清 + 按 id 剔除，同 sid 新租约保留
  fs.writeFileSync(ledger, JSON.stringify({ version: 1, leases: [
    { id: 'O1', ws: 'w', sid: liveSid, desc: '旧刀次', files: ['d.mjs'], heartbeatAt: iso(120) },
    { id: 'O2', ws: 'w', sid: liveSid, desc: '同 sid 新租约', files: ['e.mjs'], heartbeatAt: iso(5) },
  ] }, null, 2));
  const c = run(['--older-than', '60']);
  const after = JSON.parse(fs.readFileSync(ledger, 'utf8')).leases.map((l) => l.id);
  ok('--older-than 只剔除超龄的（同 sid 新的保留）', c.status === 0 && after.length === 1 && after[0] === 'O2', JSON.stringify(after));
  ok('--older-than 不走 --owner（避免误伤同 sid）', c.calls === '', c.calls);

  // ④ --json
  writeLedger();
  const d = run(['--json']);
  let parsed = null;
  try { parsed = JSON.parse(d.stdout); } catch { /* 解析失败留 null */ }
  ok('--json 输出机器可读结果', d.status === 0 && parsed && Array.isArray(parsed.dead) && parsed.dead.some((x) => x.sid === deadSid), d.stdout.slice(0, 160));

  // ⑤ 模块复用（注入 releaseFn / out，不外调进程）
  const lines = [];
  const calls = [];
  const e = pruneLeases({
    root, ledgerPath: ledger, dryRun: false, out: (s) => lines.push(s),
    releaseFn: (sid) => { calls.push(sid); return { status: 0 }; },
  });
  ok('模块可注入释放动作并返回结构化结果', e.dead.length === 1 && calls.length === 1 && calls[0] === deadSid && e.released === 1, JSON.stringify({ dead: e.dead.length, calls, released: e.released }));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} lease-prune ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
