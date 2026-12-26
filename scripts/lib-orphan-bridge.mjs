// 孤儿桥判定（2026-12-22）
//
// 为什么单独抽出来：`ops stop` 过去只用 state/bridge.lock 里的 pid 判断「停没停干净」。
// 12-22 19:44 的现场打破了这个前提——pid=41140 是 16:51 起的桥，父进程早已退出，
// bridge.lock 里记的又是别人（48780），于是 stop 报「已停止」exit 0，而这个旧桥
// 一直占着 OneBot 连接，让后面每次新桥启动都被「端口已被一个健康实例占用 → 本次启动
// 自动退出」挡回去。结果是当天所有修复都没真正上线，而我以为桥在跑新代码。
//
// 判定只用两条事实：命令行确实是桥本体（调用方负责筛）、父进程已经不在了。
// 父进程还活着的桥一律不动——那是守护正常拉起的实例，不是残留。
import { execFileSync } from 'node:child_process';
import { EXE } from './lib-exe.mjs';

/**
 * 「这个 pid 还活着吗」——pickOrphanBridges 要的就是这个语义。
 *
 * 2026-12-23 修（审查挑出的高优先级）：ops.mjs 过去把 pidRegistered（查 bridge.lock 登记表）
 * 当成 alive 传进来。登记表里没有 ≠ 进程已死：守护正常拉起、还没来得及登记的桥，会被判成
 * 孤儿直接 SIGKILL；反过来真孤儿的父 pid 恰好等于登记过的 pid，就会被当成活着而漏杀。
 * 判定必须看内核，不看登记表。
 */
export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    // Windows 上对别的用户的进程 kill 0 会 EPERM（实测 pid 4 → EPERM），libuv 也可能把
    // ERROR_ACCESS_DENIED 映射成 EACCES —— 两者都是「在，但动不了」，不是「不在」。
    // 只认 EPERM 会把这类桥的父进程判成已死，进而误杀守护正常拉起的桥（审查器 2026-12-23 挑出）。
    return Boolean(e && (e.code === 'EPERM' || e.code === 'EACCES'));
  }
}

/**
 * 把「命令行是桥本体」的进程连父 pid 一起列出来。
 * 只读、只落 pid，不碰任何进程状态；判定交给下面的纯函数 pickOrphanBridges。
 *
 * 2026-12-23 从 scripts/ops.mjs 搬进来：ops.mjs 已顶到 1200 行天花板（file-cap 闸），
 * 而这段本来就属「孤儿桥」这件事——扫描与判定同处一文件，ops 只留调用。
 */
export function scanBridgeProcs() {
  try {
    if (process.platform === 'win32') {
      // 2026-12-22 审查挑出的高优先级：原来用 -like '*src\bridge.js*'，只认反斜杠。
      // 本机桥有两种启法（spawn-hidden 传 /srv/qq-bridge\src\bridge.js，daemon 有正斜杠的），
      // 一旦命令行是 src/bridge.js 就整张表扫成空，孤儿永远抓不到。改用正则两种斜杠都认。
      const ps = 'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | Where-Object { $_.CommandLine -match \'src[\\\\/]bridge\\.js\' } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';
      const out = execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
      return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        const [pid, ppid] = l.split(/\s+/).map(Number);
        return Number.isInteger(pid) ? { pid, ppid } : null;
      }).filter(Boolean);
    }
    const out = execFileSync(EXE('ps'), ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 8000 });
    return out.split(/\r?\n/).filter((l) => /src[/\\]bridge\.js/.test(l)).map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s/);
      return m ? { pid: Number(m[1]), ppid: Number(m[2]) } : null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * @param {Array<{pid:number, ppid:number}>} procs 命令行已筛成「桥本体」的进程表
 * @param {(pid:number)=>boolean} alive 判断某个 pid 是否还活着
 * @returns {number[]} 孤儿桥的 pid（保持输入顺序）
 */
export function pickOrphanBridges(procs, alive) {
  const orphans = [];
  for (const p of procs || []) {
    if (!p) continue;
    const pid = Number(p.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const ppid = Number(p.ppid);
    // 父 pid 缺失，或父就是自己：都是「没有父进程可依」的形态
    if (!Number.isInteger(ppid) || ppid <= 0 || ppid === pid) {
      orphans.push(pid);
      continue;
    }
    if (!alive(ppid)) orphans.push(pid);
  }
  return orphans;
}

/**
 * 清掉孤儿桥：父进程已不在的那些，会把之后每次启动挡成「已有健康实例」。
 * 2026-12-23 随扫描一起从 ops.mjs 搬进来（同属一件事，ops 那边只留调用）。
 */
export function reapOrphanBridges(quiet = false) {
  // 2026-12-23 修（高）：第二参过去传 pidRegistered（在不在 bridge.lock 登记表），契约要的却是活体检测
  // —— 守护刚拉起未登记的桥会被误杀，真孤儿的父 pid 恰好登记过又会被漏杀。
  const orphans = pickOrphanBridges(scanBridgeProcs(), isPidAlive);
  const failed = [];
  for (const pid of orphans) {
    try {
      process.kill(pid, 'SIGKILL');
      if (!quiet) console.log(`[ops] 已清理孤儿桥 pid=${pid}（父进程已退出）`);
    } catch (e) {
      failed.push(pid);
      if (!quiet) console.error(`[ops] 孤儿桥 pid=${pid} 杀不掉：${e.message}`);
    }
  }
  // SIGKILL 异步投递：立刻重扫会看到还没消失的同一 pid，把成功清理记成 exit 4。改成最多等 3s 轮询。
  let after = orphans.length ? pickOrphanBridges(scanBridgeProcs(), isPidAlive) : [];
  for (let i = 0; i < 6 && after.length; i += 1) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    after = pickOrphanBridges(scanBridgeProcs(), isPidAlive);
  }
  return { killed: orphans, failed, after };
}
