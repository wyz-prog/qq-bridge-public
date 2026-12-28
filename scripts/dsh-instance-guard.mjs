#!/usr/bin/env node
/**
 * dsh-instance-guard.mjs —— 拉 DSH 之前先问一句「是不是已经有一个了」。
 *
 * 为什么要有它（2026-12-16）：
 *   `.credentials.yaml.lock` 被抢是黑窗口的直接原因，但**锁为什么会被抢**是另一件事——
 *   机器上同时活着多个 `DeepSeek Harness.exe` **主进程**（26828/11912/33200/35836 都出现过），
 *   它们抢同一份 `~/.dsh/.credentials.yaml`。atomic-write 只等 2 秒，等不到就抛
 *   `startup failed: 1 required plugin did not activate`，主窗口黑掉。
 *   Electron 官方解法是 `app.requestSingleInstanceLock()`，但那是 asar 里的代码，改它要重打包；
 *   这里从外部补一道：拉起前枚举主实例，已有就**不拉**，只把已有窗口叫到前面。
 *
 * 怎么认「主进程」：Electron 一个实例会派生渲染/GPU/utility 子进程，
 *   子进程的 ParentProcessId 也是 `DeepSeek Harness.exe`；
 *   主进程的父进程是 explorer / wscript / 别的程序。所以：
 *   **父进程不属于 DSH 进程集合的那个，就是主进程。**
 *
 * 用法：
 *   node scripts/dsh-instance-guard.mjs --check [--json]   # 看现在有几个主实例
 *   node scripts/dsh-instance-guard.mjs --activate [--pid N]  # 把窗口叫到前台
 *   node scripts/dsh-instance-guard.mjs --self-test        # 纯函数自测
 */
import { spawnSync } from 'node:child_process';

export const EXE_NAME = 'DeepSeek Harness.exe';

/** 纯函数：从 Win32_Process 列表里挑出「主进程」。procs: [{ProcessId, ParentProcessId, Alive?, IsChild?}] */
export function pickRoots(procs) {
  const list = Array.isArray(procs) ? procs : [];
  const ids = new Set(list.map((p) => Number(p.ProcessId)));
  return list
    // ① 按命令行排掉 Electron 子进程：官方给渲染/GPU/utility 进程一律加 `--type=...`，
    //    这条比「父 pid 在不在名单里」硬得多。2026-12-23 实测踩到反例：用 vbs 拉起的真主进程
    //    父进程（wscript）早已退出、窗口句柄又还没建好，被「父已死且无窗口」判据误判成孤儿剔掉，
    //    guard 于是报「主实例 0 个」——这时再拉一次就是双实例抢凭据锁。改用命令行判子进程。
    .filter((p) => p.IsChild !== true)
    // ② 父进程还在名单里的，是别人的子进程，不是根
    .filter((p) => !ids.has(Number(p.ParentProcessId)))
    // ③ CIM 快照滞后：刚被 taskkill 的进程还会在名单里停留约 1 秒，
    //    名字在、其实已死（现场杀完 400ms 仍报 blocked=true / exit=3）。按真实存活再筛一遍。
    .filter((p) => p.Alive !== false);
}

/** 同步睡一会儿：判断前留出「刚被杀的进程彻底退干净」的窗口。不依赖外部命令。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* 不支持就不等 */ }
}

/** 读当前进程快照。失败返回 []，调用方自己决定要不要当「没实例」。 */
export function listDshProcs({ powershell = 'powershell.exe' } = {}) {
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    `$p = @(Get-CimInstance Win32_Process -Filter "Name='${EXE_NAME}'" | Select-Object ProcessId,ParentProcessId,@{n='Created';e={$_.CreationDate.ToString('o')}},@{n='Alive';e={ [bool](Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue) }},@{n='IsChild';e={ if ($_.CommandLine -match '--type=') { $true } else { $false } }})`,
    'ConvertTo-Json -InputObject $p -Compress -Depth 3',
  ].join('; ');
  // 注意：不要用 -AsArray（PowerShell 5.1 没有这个参数，会整条命令失败、stdout 为空，
  // 表现为「0 个实例」——比拦错更危险，因为守卫会以为没人而放行第二个）。
  const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', timeout: 20000, windowsHide: true,
  });
  if (r.status !== 0) return { ok: false, procs: [], error: String(r.stderr || r.error || '').slice(0, 200) };
  const raw = String(r.stdout || '').trim();
  if (!raw) return { ok: true, procs: [] };
  try {
    const arr = JSON.parse(raw);
    return { ok: true, procs: Array.isArray(arr) ? arr : [arr] };
  } catch (error) {
    return { ok: false, procs: [], error: `解析进程列表失败：${String(error?.message ?? error).slice(0, 160)}` };
  }
}

/** 把窗口叫到前台。失败返回 false（不抛）。 */
export function activateWindow(pid, { powershell = 'powershell.exe' } = {}) {
  const ps = `$s = New-Object -ComObject WScript.Shell; $null = $s.AppActivate(${Number(pid)})`;
  const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  });
  return r.status === 0;
}

/** launch 前的守卫：有主实例就不该再拉。返回 {blocked, roots, activated}。 */
export function guardBeforeLaunch({ skip = false, powershell } = {}) {
  if (skip) return { blocked: false, roots: [], activated: false, reason: 'skip' };
  let snap = listDshProcs({ powershell });
  if (!snap.ok) return { blocked: false, roots: [], activated: false, reason: `读不到进程（宁可拉也不误拦）：${snap.error}` };
  let roots = pickRoots(snap.procs);
  // 0 个主实例但名单非空 = 只剩刚被杀的主进程留下的孤儿。等它们退干净再判一次，
  // 否则 taskkill 后那 1~2 秒会误拦（现场 16:07 连拦三次、exit=3）。
  if (!roots.length && snap.procs.length) {
    sleepSync(1500);
    snap = listDshProcs({ powershell });
    if (!snap.ok) return { blocked: false, roots: [], activated: false, reason: `重查读不到进程：${snap.error}` };
    roots = pickRoots(snap.procs);
  }
  if (!roots.length) return { blocked: false, roots: [], activated: false, reason: '没有主实例' };
  const main = roots[0];
  const activated = activateWindow(main.ProcessId, { powershell });
  return { blocked: true, roots, activated, reason: `已有主实例 pid=${main.ProcessId}` };
}

/* ───────────────────────────── CLI ───────────────────────────── */
const isMain = import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`;
if (isMain) {
  const argv = process.argv.slice(2);
  const has = (f) => argv.includes(f);
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

  if (has('--self-test')) {
    const cases = [
      { name: '单实例：主 + 4 子（父在名单）', want: 1 },
      { name: '两个实例并存', want: 2 },
      { name: '孤儿：主进程已死、只剩子进程（无 --type 信息）', want: 2, note: '不知道是不是子进程时宁可多拦也不双拉' },
      { name: '刚被杀留下的子进程（命令行带 --type=）', want: 0, note: '2026-12-23 修：Electron 子进程一律带 --type=，这条比父 pid 判据硬' },
      { name: '真主进程由 vbs 拉起、父已退出、窗口还没建好', want: 1, note: '2026-12-23 真机踩到的误判：必须保住，否则双实例抢凭据锁' },
      { name: '名字还在、其实已经死了（CIM 快照滞后）', want: 0, note: '2026-12-23 真杀实测：杀完 400ms 快照里仍有它' },
    ];
    const one = [
      { ProcessId: 100, ParentProcessId: 555 },
      { ProcessId: 101, ParentProcessId: 100 },
      { ProcessId: 102, ParentProcessId: 100 },
      { ProcessId: 103, ParentProcessId: 100 },
      { ProcessId: 104, ParentProcessId: 100 },
    ];
    const two = [
      ...one,
      { ProcessId: 200, ParentProcessId: 556 },
      { ProcessId: 201, ParentProcessId: 200 },
    ];
    const allChild = [
      { ProcessId: 101, ParentProcessId: 100 },
      { ProcessId: 102, ParentProcessId: 100 },
    ];
    // 刚 taskkill 完：主 100 已退，剩两个子进程，命令行带 --type=（CIM 已标记 IsChild）
    const deadOrphans = [
      { ProcessId: 101, ParentProcessId: 100, IsChild: true },
      { ProcessId: 102, ParentProcessId: 100, IsChild: true },
    ];
    // 真主进程：由 wscript 拉起、父已退出、主窗口句柄还没建（实测 16804 就是这样被误剔的）
    const vbsLaunched = [
      { ProcessId: 16804, ParentProcessId: 9999, Alive: true, IsChild: false },
      { ProcessId: 16805, ParentProcessId: 16804, Alive: true, IsChild: true },
    ];
    // 刚 taskkill 完的瞬间：CIM 快照里还有它，但进程其实已经死了
    const ghost = [
      { ProcessId: 21412, ParentProcessId: 32860, Alive: false, IsChild: false },
    ];
    const got = [pickRoots(one), pickRoots(two), pickRoots(allChild), pickRoots(deadOrphans), pickRoots(vbsLaunched), pickRoots(ghost)].map((r) => r.length);
    const want = [1, 2, 2, 0, 1, 0];
    let fail = 0;
    got.forEach((g, i) => {
      const ok = g === want[i];
      if (!ok) fail += 1;
      console.log(`${ok ? '✓' : '✗'} ${cases[i].name}：期望 ${want[i]}，得到 ${g}`);
    });
    console.log(fail ? `✗ ${fail} 条失败` : `✓ ${got.length}/${got.length} 条通过`);
    process.exit(fail ? 1 : 0);
  }

  if (has('--activate')) {
    const pid = Number(val('--pid') || 0);
    if (!pid) { console.log(JSON.stringify({ ok: false, error: '需要 --pid' })); process.exit(2); }
    const ok = activateWindow(pid);
    console.log(JSON.stringify({ ok, pid }));
    process.exit(ok ? 0 : 1);
  }

  // 给 .bat / .ps1 这类外部拉起路径用：**已经有任何一个主实例就拦**。
  // 为什么不能只用 --check：--check 只在主实例 >1 时返回 3，好让监控去报警；
  // 但"手上一个主实例、再 start 一次"正是双实例的来源，必须拦在 0→1 之前。
  // 拦住时顺手把已有窗口叫到前台——人本来想看那个窗口。
  if (has('--before-launch')) {
    const r = guardBeforeLaunch({});
    console.log(JSON.stringify(r));
    process.exit(r.blocked ? 3 : 0);
  }

  // 默认 --check
  const snap = listDshProcs();
  const roots = pickRoots(snap.procs);
  if (has('--json')) {
    console.log(JSON.stringify({
      ok: snap.ok, total: snap.procs.length, mains: roots.map((r) => ({ pid: r.ProcessId, parent: r.ParentProcessId, created: r.Created })),
      error: snap.error || null,
    }, null, 2));
  } else {
    console.log(`DSH 进程 ${snap.procs.length} 个｜主实例 ${roots.length} 个`);
    for (const r of roots) console.log(`  · pid=${r.ProcessId}（父 ${r.ParentProcessId}，起 ${r.Created || '?'}）`);
  }
  process.exit(roots.length > 1 ? 3 : 0);
}
