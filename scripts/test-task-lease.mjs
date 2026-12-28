#!/usr/bin/env node
/**
 * test-task-lease.mjs — 任务级租约的回归判据
 *
 * 覆盖踩踏防护的真正要点：
 *   1. check 无冲突 = 0
 *   2. 任务租约能被会话 A 占住，第二会话 guard 同文件被拒（exit 2，硬闸）
 *   3. 心跳文件按会话分袋，A 的 release 不误杀 B 的心跳
 *   4. release 后租约清零、心跳文件清除
 *
 * 用 COORD_WS 环境变量模拟两个独立会话（coord 判冲突按 ws）。测试全程用测试专用
 * 工作区名，不碰真实会话台账里的租约；结束无条件清理自己建的东西。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 测试隔离（2026-12-21）：台账指到 tmpdir，绝不碰真台账。
// 之前只隔离了 ws，台账仍写 ~/.workbuddy/coord，跑完会留下 test-lease-A 这类假会话。
process.env.COORD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-task-'));
// 心跳袋同样要隔离：真 state 里还有在跑会话的袋，混进来会让「死任务残留不算撞车」那条随机红。
const SD = (process.env.TASK_LEASE_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-state-')));

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')));
const CLI = path.join(ROOT, 'scripts', 'task-lease.mjs');
// 2026-12-24：原来写死 D:/qq-bridge/…，干净检出到别的盘就假红；改成从仓库根拼。
const FILE = path.join(ROOT, 'src', '__lease_probe__.js').replace(/\\/g, '/');   // 探针文件：不需要真实存在，租约只记路径
const WS_A = 'test-lease-A', WS_B = 'test-lease-B';

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  ' + extra : ''}`); }
}
function run(ws, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, COORD_WS: ws, NO_COLOR: '1' },
  });
}
function hbPath(ws) { return path.join(SD, `task-lease-hb-${ws}.json`); }
/** 按袋内容认人（袋名 2026-12-22 起带文件集合后缀，不能再按名字猜） */
function hbHas(needle) {
  const hbDir = path.join(SD);
  let names = [];
  try { names = fs.readdirSync(hbDir).filter((f) => /^task-lease-hb-.*\.json$/.test(f)); } catch { return false; }
  return names.some((f) => {
    try { return fs.readFileSync(path.join(hbDir, f), 'utf8').includes(needle); } catch { return false; }
  });
}
function cleanup() {
  run(WS_A, ['release', FILE]);
  run(WS_B, ['release', FILE]);
  for (const ws of [WS_A, WS_B]) { try { fs.unlinkSync(hbPath(ws)); } catch { /* ignore */ } }
}

console.log('task-lease 回归判据\n' + '='.repeat(60));
cleanup();  // 先清场，避免上次残留影响判据

// 1. 无冲突 check
{
  const r = run(WS_A, ['check', FILE]);
  ok('无冲突 check 通过', r.status === 0, `exit=${r.status}`);
}
// 2. A 占住 → B guard 同文件被拒
{
  const a = run(WS_A, ['guard', FILE, '-d', '判据A', '--ttl', '45']);
  ok('A guard 占用成功', a.status === 0, `exit=${a.status}`);
  const b = run(WS_B, ['guard', FILE, '-d', '判据B', '--ttl', '45']);
  ok('B guard 同文件被拒（跨会话硬闸）', b.status === 2, `exit=${b.status}`);
  ok('B 被拒信息点名持有者', /test-lease-A|判据A/.test(b.stdout || ''));
}
// 3. 心跳文件（B 未占用，故无 B 心跳文件）
// 2026-12-16：心跳文件名已从 `task-lease-hb-<ws>.json` 改成按**会话 id** 分袋
// （HB_KEY = ident() || ws）。测试还在按 ws 猜文件名，于是永远找不到文件而假红。
// 改成按内容认人：心跳 JSON 里有 desc，用「判据A / 判据B」区分是谁的心跳。
{
  ok('A 心跳文件存在（按会话 id 落袋，不按 ws 命名）', hbHas('判据A'));
  ok('B 无心跳文件（被拒不该留心跳）', !hbHas('判据B'));
  // A 的 release 不该动 B（此处 B 本就没有，验证 A release 只清自己）
  const a = run(WS_A, ['release', FILE]);
  ok('A release 成功', a.status === 0, `exit=${a.status}`);
  ok('A 心跳文件已清除', !hbHas('判据A'));
}
// 4. release --all 必须能停掉 guard 起的心跳（2026-12-22 审查补 task-lease.mjs:63）
//    分袋后 release --all 的 files 为空、后缀为空，只按 hbFile([]) 找会漏掉 guard 写的袋，
//    心跳停不掉 → 已释放的租约被下一拍续回来（租约复活）。判据锁死这个面。
{
  const a = run(WS_A, ['guard', FILE, '-d', '判据ALL', '--ttl', '45']);
  ok('guard 起心跳成功（判据ALL）', a.status === 0, `exit=${a.status}`);
  ok('心跳袋存在（判据ALL）', hbHas('判据ALL'));
  const r = run(WS_A, ['release', '--all']);
  ok('release --all 成功', r.status === 0, `exit=${r.status}`);
  ok('release --all 后心跳袋已清光（不漏袋）', !hbHas('判据ALL'));
  ok('release --all 后心跳进程被处理', /心跳进程:\s*(killed|skip)/.test(r.stdout || ''));
  let n = 0;
  try { n = JSON.parse(fs.readFileSync(path.join(process.env.COORD_DIR, 'leases.json'), 'utf8')).leases.length; } catch { n = 0; }
  ok('release --all 后台账 0 条', n === 0, `leases=${n}`);
}

// 5. board：跨会话任务板（2026-12-23）
//    判据锁三件：① 能列出别人的任务名；② 活着的袋判「心跳在跑」而不是「已死」
//    （第一版用袋文件 mtime 当存活判据，把 9 个活任务全误标成死，这里防复发）；
//    ③ 同一文件被两个任务声明必须报撞车（只按 sid 比会漏掉同会话内部打叠）。
{
  const dir = path.join(SD);
  const probeA = 'task-lease-hb-boardprobe-a.json';
  const probeB = 'task-lease-hb-boardprobe-b.json';
  const probeC = 'task-lease-hb-boardprobe-c.json';
  // 探针路径必须由 ROOT 拼，不能写死本机盘符 —— 测试要能在 Linux runner 上跑（fixture-hostpath 闸）。
  const shared = path.join(ROOT, 'src', '__board_probe__.js');
  const mk = (file, desc, sid, pid = process.pid) => fs.writeFileSync(path.join(dir, file), JSON.stringify({
    pid, files: [shared], desc, sid,
    started: new Date().toISOString(), intervalMs: 60000,
  }));
  try {
    mk(probeA, '__BOARD_P1__', 'board-probe-sid-1');
    mk(probeB, '__BOARD_P2__', 'board-probe-sid-2');
    const o = run(WS_A, ['board']).stdout || '';
    ok('board 打出任务板标题', o.includes('会话任务板'));
    ok('board 列到两个假任务（跨会话）', o.includes('__BOARD_P1__') && o.includes('__BOARD_P2__'));
    ok('board 按 pid 判活，不误报已死', !/__BOARD_P[12]__[\s\S]{0,300}?心跳进程已死/.test(o));
    ok('board 报出同文件被两任务撞车', /撞车/.test(o) && /__board_probe__\.js/i.test(o));
    // 死心跳的残留声明不该算撞车（审查 b676cffc：把死任务当并行任务会让活任务被误报要停手）
    fs.unlinkSync(path.join(dir, probeB));
    mk(probeC, '__BOARD_P3_DEAD__', 'board-probe-sid-3', 999999);   // 这个 pid 必不存在
    const o2 = run(WS_A, ['board']).stdout || '';
    ok('死任务的残留声明不算撞车', /无撞车/.test(o2), /撞车/.test(o2) ? '仍报撞车' : '');
    ok('死任务残留单独列提示', /已停心跳任务/.test(o2));
  } finally {
    for (const f of [probeA, probeB, probeC]) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  }
}

// 6. 心跳守护合并（2026-12-23）：一个会话只一个守护，多任务共用同一拍心跳；
//    释放单个任务不停守护，袋子清空才停；守护被外部杀掉后下一次 guard 自动重拉。
{
  const SID = 'test-lease-daemon-sid';
  const runD = (args) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, COORD_SID: SID, COORD_WS: 'test-lease-D', NO_COLOR: '1' },
  });
  const daemonPath = path.join(SD, `task-lease-hb-${SID}.daemon.json`);
  const readD = () => { try { return JSON.parse(fs.readFileSync(daemonPath, 'utf8')); } catch { return null; } };
  const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); } };
  const F1 = path.join(ROOT, 'src', '__daemon_probe_1__.js');
  const F2 = path.join(ROOT, 'src', '__daemon_probe_2__.js');
  try {
    const a = runD(['guard', F1, '-d', '判据D1', '--ttl', '45']);
    const d1 = readD();
    ok('守护模式 guard 成功（判据D1）', a.status === 0, `exit=${a.status}`);
    ok('起了 1 个会话守护', !!(d1 && d1.pid && alive(d1.pid)), `pid=${d1 && d1.pid}`);
    // 2026-12-23 事故：守护文件里把 files 写成数字（条数），review-wip-auto 把它当数组迭代 → 回执崩在
    // 「number 3 is not iterable」。判据：守护文件里 files 要么不存在、要么是数组。
    ok('守护文件不带非数组 files 字段', !d1 || !('files' in d1) || Array.isArray(d1.files), `files=${d1 && typeof d1.files}`);
    const b = runD(['guard', F2, '-d', '判据D2', '--ttl', '45']);
    const d2 = readD();
    ok('第二个任务复用同一个守护（不新增进程）', b.status === 0 && !!d2 && !!d1 && d2.pid === d1.pid, `pid=${d2 && d2.pid}`);
    const r1 = runD(['release', F1]);
    const d3 = readD();
    ok('释放一个任务后守护仍在（还有别的袋）', r1.status === 0 && !!d3 && alive(d3.pid), `pid=${d3 && d3.pid}`);
    try { process.kill(Number(d3.pid)); } catch { /* 已在退出 */ }
    await new Promise((r) => setTimeout(r, 400));
    const c = runD(['guard', F1, '-d', '判据D3', '--ttl', '45']);
    const d4 = readD();
    ok('守护被杀后下次 guard 自动重拉', c.status === 0 && !!d4 && d4.pid !== d3.pid && alive(d4.pid), `pid=${d4 && d4.pid}`);
    const r2 = runD(['release', '--all']);
    ok('清空本会话袋子后守护自动停', r2.status === 0 && !readD(), readD() ? `pid=${readD().pid}` : '');
  } finally {
    for (const f of [F1, F2]) { try { runD(['release', f]); } catch { /* ignore */ } }
    const dd = readD();
    if (dd && dd.pid) { try { process.kill(Number(dd.pid)); } catch { /* ignore */ } }
    const stDir = path.join(SD);
    let names = [];
    try { names = fs.readdirSync(stDir); } catch { names = []; }
    for (const f of names) {
      if (f.startsWith(`task-lease-hb-${SID}`)) { try { fs.unlinkSync(path.join(stDir, f)); } catch { /* ignore */ } }
    }
  }
}

cleanup();
console.log('='.repeat(60));
console.log(`结果：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
