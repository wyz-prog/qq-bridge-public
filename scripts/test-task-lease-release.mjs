#!/usr/bin/env node
// task-lease release / prune 的范围测试（2026-12-12）
//   ① 有 sid + --all → 只按 sid 清
//   ② 无 sid、无本地身份（SESSION_IDENTITY=off）+ 有本地心跳记录 → 只还记录里的文件
//   ③ 无 sid、无身份、无记录 + --all → 拒绝（exit 2），不调用 coord
//   ④ --force-all → 才按 ws 全清
//   ⑤ --owner <词> → 按持有者强清（且不能被自动补的 sid 顶掉）
//   ⑥ 本地锚点身份：无 sid 时自动生成 loc-… 并按它清（社区口径：owner = pid + 启动时间）
//   ⑦ prune：只清"锚点进程已死"的；锚点还活着的超龄租约只报告
// 用假 coord（COORD_CLI）记录参数，不碰真实台账。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { procStart } from './session-identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');
let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-rel-'));
const fakeCoord = path.join(tmp, 'fake-coord.mjs');
const probe = path.join(tmp, 'argv.log');
fs.writeFileSync(fakeCoord, `import fs from 'node:fs';
const a = process.argv.slice(2);
fs.appendFileSync(process.env.PROBE_LOG, a.join(' ') + '\\n');
if (process.env.FAKE_ZERO === '1' && a[0] === 'release' && !a.includes('--owner')) console.log('✓ 已释放 0 项租约 [qq-bridge]');
`);
const hbPath = (key) => path.join(ROOT, 'state', `task-lease-hb-${key}.json`);
const sessDir = path.join(ROOT, 'state', 'lease-sessions');
const NO_SID = { COORD_SID: '', TRAE_SESSION_ID: '', CLAUDE_SESSION_ID: '', CODEBUDDY_SESSION_ID: '' };
const OFF = { ...NO_SID, SESSION_IDENTITY: 'off' };

const run = (args, env = {}) => {
  try { fs.rmSync(probe, { force: true }); } catch { /* 不存在 */ }
  const r = spawnSync(process.execPath, [LEASE, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, COORD_CLI: fakeCoord, PROBE_LOG: probe, COORD_EVENTS: path.join(tmp, 'events.log'), ...env },
  });
  let sent = '';
  try { sent = fs.readFileSync(probe, 'utf8').trim(); } catch { /* 没调用 */ }
  return { ...r, sent };
};

const ws = 'test-lease-rel';
const hb = hbPath(ws);
const cleanup = () => {
  for (const p of [hb]) { try { fs.rmSync(p, { force: true }); } catch { /* 不存在 */ } }
};

try {
  fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });

  // ① 有 sid
  const a = run(['release', '--all'], { ...NO_SID, COORD_SID: 'sid-abc123', SESSION_IDENTITY: 'off' });
  ok('有 sid + --all → 按 sid 精确清', a.status === 0 && a.sent === 'release --all --sid sid-abc123', a.sent);

  // ② 无 sid + 无身份 + 本地记录
  fs.writeFileSync(hb, JSON.stringify({ files: ['scripts/x.mjs', 'scripts/y.mjs'], desc: 't' }));
  const b = run(['release', '--all'], { ...OFF, COORD_WS: ws });
  ok('无 sid 无身份 + 有本地记录 → 只还记录里的文件', b.status === 0 && b.sent === 'release scripts/x.mjs scripts/y.mjs', b.sent);

  // ③ 无 sid + 无身份 + 无记录 → 拒绝
  cleanup();
  const c = run(['release', '--all'], { ...OFF, COORD_WS: ws });
  ok('无 sid 无身份无记录 → 拒绝且不调 coord', c.status === 2 && c.sent === '' && /拒绝按工作区全清/.test(`${c.stdout}${c.stderr}`), `${c.status} ${c.sent}`);

  // ④ --force-all 显式全清
  const d = run(['release', '--all', '--force-all'], { ...OFF, COORD_WS: ws });
  ok('--force-all → 才按 ws 全清', d.status === 0 && d.sent === 'release --all', d.sent);

  // ⑤ --owner（不能被自动补的 sid 顶掉）
  const e = run(['release', '--owner', 'agent-b'], { ...OFF, COORD_WS: ws });
  ok('--owner → 按持有者强清', e.status === 0 && e.sent === 'release --owner agent-b', e.sent);

  // ⑥ 本地锚点身份：无 sid 也能精确到本会话
  const f = run(['release', '--all'], { ...NO_SID, COORD_WS: ws, SESSION_IDENTITY: '' });
  ok('无 sid → 本地锚点身份 loc-… 精确清', f.status === 0 && /^release --all --sid loc-/.test(f.sent), f.sent);
  const localSid = (f.sent.match(/--sid (loc-\S+)/) || [])[1] || '';
  ok('会话记录落盘（state/lease-sessions）', !!localSid && fs.existsSync(path.join(sessDir, `${localSid}.json`)), localSid);

  // ⑦ prune：锚点已死的清掉，活着的只报告
  const deadSid = 'loc-999999-0-dead';
  const liveSid = `loc-${process.pid}-${procStart(process.pid) || '0'}-live`;
  fs.mkdirSync(sessDir, { recursive: true });
  fs.writeFileSync(path.join(sessDir, `${deadSid}.json`), JSON.stringify({ sid: deadSid, anchorPid: 999999, anchorStart: '', ws }));
  fs.writeFileSync(path.join(sessDir, `${liveSid}.json`), JSON.stringify({ sid: liveSid, anchorPid: process.pid, anchorStart: procStart(process.pid), ws }));
  const ledger = path.join(tmp, 'leases.json');
  fs.writeFileSync(ledger, JSON.stringify({ version: 1, leases: [
    { ws, sid: deadSid, desc: '死会话 #sid=' + deadSid, files: ['a.mjs'], heartbeatAt: new Date().toISOString() },
    { ws, sid: liveSid, desc: '活会话 #sid=' + liveSid, files: ['b.mjs'], heartbeatAt: new Date(Date.now() - 3 * 3600e3).toISOString() },
    { ws, desc: '旧租约无 sid', files: ['c.mjs'], heartbeatAt: new Date(Date.now() - 3 * 3600e3).toISOString() },
  ] }));
  const g = run(['prune', '--max-age', '90'], { ...OFF, COORD_LEASES: ledger });
  ok('prune 只清锚点已死的租约', g.status === 0 && g.sent === `release --owner ${deadSid}`, g.sent);
  ok('prune 对活会话/无 sid 旧单只报告', /锚点 .* 存活/.test(g.stdout) && /台账无 sid/.test(g.stdout), g.stdout.slice(-400));

  // ⑧ sid 对不上（换 shell 导致锚点变）时，按文件回查旧心跳袋，用 --owner 精确解
  const oldHb = hbPath('oldsess123');
  fs.writeFileSync(oldHb, JSON.stringify({ sid: 'oldsess123', files: ['scripts/q.mjs'], desc: 't' }));
  const h = run(['release', 'scripts/q.mjs'], { ...OFF, COORD_WS: ws, FAKE_ZERO: '1' });
  ok('sid 对不上 → 按文件回退 --owner 旧 sid', h.status === 0
    && h.sent.includes('release scripts/q.mjs') && h.sent.includes('release --owner oldsess123'), h.sent);
  try { fs.rmSync(oldHb, { force: true }); } catch { /* 不存在 */ }

  // ⑨ 心跳袋按文件集合分袋后，release --all 必须扫到「本会话名下全部袋」（审查 b43f4f1 的发现 1）
  //    袋名 = task-lease-hb-<sid>-<files 哈希>.json；只按 hbFile([]) 找会漏，心跳停不掉，已释放的租约被下一拍续回来。
  const hbSid = 'sid-hbbag-abc';
  const bagged = path.join(ROOT, 'state', `task-lease-hb-${hbSid}-deadbeef.json`);
  fs.writeFileSync(bagged, JSON.stringify({ pid: 999999, files: ['scripts/z.mjs'], desc: 't', sid: hbSid }));
  const i = run(['release', '--all'], { ...NO_SID, COORD_SID: hbSid, SESSION_IDENTITY: 'off' });
  ok('分袋后 release --all 仍能停掉心跳（袋被删）', i.status === 0 && !fs.existsSync(bagged), `exit=${i.status} 袋还在=${fs.existsSync(bagged)}`);
  try { fs.rmSync(bagged, { force: true }); } catch { /* 不存在 */ }

  for (const sid of [localSid, deadSid, liveSid]) { try { fs.rmSync(path.join(sessDir, `${sid}.json`), { force: true }); } catch { /* 不存在 */ } }
} finally {
  cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} task-lease release/prune 范围 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
