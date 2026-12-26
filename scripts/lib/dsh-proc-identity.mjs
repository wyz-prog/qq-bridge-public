// DSH 进程身份判定：一个 pid 是不是 DSH，以及用启动时间比世代。
//
// 为什么从 dsh-guard.mjs 抽出来（2026-12-19）：guard 主文件卡在 file-cap 的上限边上
// （1189 行 vs 基线 1163），这两段是纯判定、不碰 guard 的状态与锁，独立成模块最干净。
//
// 「谁算合法持有者」的来龙去脉（原注释一并搬过来，别丢）：
//   用**启动时间**判世代，不用 pid 身份也不用祖先链。
//   实测（2026-12-14）：锁的持有者常是 main 的 host/utility 子进程（46728 / 29684 / 3356），
//   而且它的祖先链常常断在已经退出的 launcher 上 —— 祖先链走不通时会落到
//   「保守保留」，上一代的锁就永远摘不掉、新实例照旧卡死。启动时间稳定：
//   早于新实例 5 秒以上启动的就是被替换的那一代。
import { execFileSync } from 'node:child_process';

const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

export function isDshProcess(pid, exe = null) {
  try {
    const cmd = exe ? exe('tasklist') : 'tasklist';
    const out = execFileSync(cmd, ['/fi', `PID eq ${pid}`, '/fo', 'csv'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return /DeepSeek Harness\.exe/i.test(out);
  } catch { return false; }
}

export function startedBefore(holderPid, newGenPid) {
  try {
    const script = `$h=(Get-CimInstance Win32_Process -Filter ("ProcessId=${holderPid}") -ErrorAction SilentlyContinue).CreationDate;`
      + ` $n=(Get-CimInstance Win32_Process -Filter ("ProcessId=${newGenPid}") -ErrorAction SilentlyContinue).CreationDate;`
      + ` if(-not $h -or -not $n){'keep'}elseif(($n - $h).TotalSeconds -gt 5){'old'}else{'keep'}`;
    const out = execFileSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
    return out.slice(-3) === 'old';
  } catch { return false; } // 判不出来就保守保留，不硬删活锁
}

// 判断 pid 是否真活着（原在 restart-dsh-when-idle.mjs，2026-12-19 一并搬来，语义未改）。
//
// 为什么不能只用 `process.kill(pid, 0)`（2026-11-28 实测踩到）：
// Windows 上 Node 对已退出的 pid 调 `process.kill(pid, 0)` **不一定抛 ESRCH**
// （signal 0 在 win32 走的是「打开进程句柄」这条路径，pid 刚被回收/权限受限时
// 会静默成功）。后果是锁文件里留一个死 pid，之后每次 `dsh-restart` 都打印
// 「已有实例在等（pid xxx）」直接退出——18:58 起的实例 19:11 就没了，可 19:18
// 的两次重启仍被它堵住，DSH 一直停在 18:36 那个进程上，新插件永远不生效。
// 所以 win32 上再用 tasklist 复核一次；只认输出里出现该 pid 才算活。
export function pidAlive(pid, exe = null) {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform === 'win32') {
    try {
      const cmd = exe ? exe('tasklist') : 'tasklist';
      const out = execFileSync(cmd, ['/FI', `PID eq ${pid}`, '/NH'], {
        encoding: 'utf8', windowsHide: true, timeout: 8000,
      });
      return new RegExp(`\\b${pid}\\b`).test(out);
    } catch { return false; }
  }
  return true;
}