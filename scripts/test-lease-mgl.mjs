#!/usr/bin/env node
/**
 * test-lease-mgl.mjs — 多粒度锁（MGL）回归判据（2026-12-21）
 *
 * 对应 coord.js 的 MODE_COMPAT / entryConflicts / findConflicts。
 * 语义来自 Gray 1975 的意向锁与 InnoDB 的落地：
 *   祖先目录持 IX/IS 只是意图，不压后代；祖先持 S/X 才隐式锁住整棵子树。
 *
 * 隔离：全部用例把 COORD_DIR 指到 os.tmpdir() 下的临时目录，绝不碰真台账
 * （教训见 docs/租约制度-20261221.md 第七节：一次回归往真台账写了 9 条假会话）。
 *
 * 用法：node scripts/test-lease-mgl.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COORD = path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-mgl-'));
const SRC = path.join(TMP, 'src');
fs.mkdirSync(SRC, { recursive: true });
for (const f of ['a.js', 'b.js', 'c.js']) fs.writeFileSync(path.join(SRC, f), '// test\n');
const SRC_DIR = SRC.replace(/\\/g, '/') + '/';
const A = (SRC_DIR + 'a.js').replace(/\\/g, '/');
const B = (SRC_DIR + 'b.js').replace(/\\/g, '/');

const baseEnv = { ...process.env, COORD_DIR: TMP, NO_COLOR: '1' };
function run(args, sid = 'sid-a', ws = 'mgl-test') {
  const r = spawnSync(process.execPath, [COORD, ...args], {
    env: { ...baseEnv, COORD_SID: sid, COORD_WS: ws }, encoding: 'utf8', windowsHide: true,
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const acquire = (args, sid) => run(['acquire', ...args], sid);
const check = (args, sid) => run(['check', ...args], sid);
const status = () => run(['status'], 'sid-a');

let pass = 0; let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '  ← ' + detail : ''}`); }
}
function reset() {
  try { fs.rmSync(path.join(TMP, 'leases.json'), { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(path.join(TMP, 'sessions.json'), { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(path.join(TMP, 'events.log'), { force: true }); } catch { /* ignore */ }
}
const ledger = () => JSON.parse(fs.readFileSync(path.join(TMP, 'leases.json'), 'utf8'));

console.log('多粒度锁（MGL）判据');

// 1) 不同文件：互不冲突（基线，MGL 不该改变这一点）
reset();
acquire([A, '-d', 'a'], 'sid-a');
ok('别人占 a.js，我抢 b.js 不冲突', check([B], 'sid-b').code === 0);

// 2) 同一文件：X 与 X 冲突
ok('别人占 a.js，我抢 a.js 冲突', check([A], 'sid-b').code === 2);

// 3) 核心：祖先 IX 不挡后代 X
reset();
acquire([SRC_DIR, '-d', '整目录意图', '--mode', 'ix'], 'sid-a');
ok('目录 IX 能占上', ledger().leases.some((l) => l.mode === 'IX'), JSON.stringify(ledger().leases.map((l) => [l.mode, l.files])));
ok('目录 IX 存在时，别人写 src/a.js 不冲突（核心）', check([A], 'sid-b').code === 0);
ok('目录 IX 存在时，别人也能打同目录 IX', check([SRC_DIR, '--mode', 'ix'], 'sid-b').code === 0);

// 4) 祖先 X：压住整棵子树
reset();
ok('目录 X 不带 --force 被拒', acquire([SRC_DIR, '-d', 'x'], 'sid-a').code === 1);
acquire([SRC_DIR, '-d', '整目录重建', '--mode', 'x', '--force'], 'sid-a');
ok('目录 X 占上后，别人写 src/a.js 冲突', check([A], 'sid-b').code === 2);
ok('目录 X 占上后，别人的目录 IX 也冲突', check([SRC_DIR, '--mode', 'ix'], 'sid-b').code === 2);
ok('目录 X 占上后，同会话自己还能写子文件', check([A], 'sid-a').code === 0);

// 5) 目录租约必须声明 mode
reset();
const noMode = acquire([SRC_DIR, '-d', '没写 mode'], 'sid-a');
ok('目录不带 --mode 被拒，且提示 --mode ix', noMode.code === 1 && noMode.out.includes('--mode ix'));

// 6) 目录与文件不能混在一次 acquire
reset();
const mixed = acquire([SRC_DIR, A, '-d', '混用'], 'sid-a');
ok('目录+文件混用被拒', mixed.code === 1 && mixed.out.includes('不能混'));

// 7) 折叠按 mode 分组：同 desc 的 IX 与 X 各自一条
reset();
acquire([SRC_DIR, '-d', '同任务', '--mode', 'ix'], 'sid-a');
acquire([A, '-d', '同任务'], 'sid-a');
acquire([B, '-d', '同任务'], 'sid-a');
const ls = ledger().leases.filter((l) => l.sid === 'sid-a');
ok('同 desc 同 mode 折叠、不同 mode 分开（应 2 条：IX + X）', ls.length === 2, `实际 ${ls.length} 条`);
const xLease = ls.find((l) => l.mode === 'X');
ok('X 那条含 2 个文件（折叠生效）', xLease && xLease.files.length === 2, JSON.stringify(xLease && xLease.files));

// 8) 部分释放不影响另一条
run(['release', B], 'sid-a');
const after = ledger().leases.filter((l) => l.sid === 'sid-a');
ok('释放 b.js 后 IX 那条还在、X 那条剩 1 文件',
  after.length === 2 && after.find((l) => l.mode === 'X').files.length === 1,
  JSON.stringify(after.map((l) => [l.mode, l.files.length])));

// 9) status 能看出意图锁
acquire([SRC_DIR, '-d', '意图锁展示', '--mode', 'ix'], 'sid-c');
ok('status 给意图锁加标记', status().out.includes('IX·意图锁'));

// 10) 台账条数上限：同任务批量 30 个文件只留 1 条 X
reset();
const many = [];
for (let i = 0; i < 30; i++) {
  const p = path.join(SRC, `bulk-${i}.js`);
  fs.writeFileSync(p, '// x\n');
  many.push(p.replace(/\\/g, '/'));
}
for (const p of many) acquire([p, '-d', '批量入库'], 'sid-a');
ok('30 个文件分批 acquire → 只留 1 条租约', ledger().leases.length === 1 && ledger().leases[0].files.length === 30,
  `${ledger().leases.length} 条 / ${(ledger().leases[0] || {}).files?.length} 文件`);

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
