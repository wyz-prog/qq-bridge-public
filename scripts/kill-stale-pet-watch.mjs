#!/usr/bin/env node
// 清理遗留的 dsh-pet-watch 轮询进程（2026-11-21）
//
// 为什么要它：
//   ① pet-watch 是 DSH 拉起的长驻子进程，DSH 重启时子进程不一定跟着死，会变孤儿；
//   ② 2026-11-21 修 surface 参数时手动拉起过一个（pid 34988），它不在 DSH 管理下；
//   ③ 两个 watch_loop.py 同时跑会抢 danmaku 端口 7788，后起的那个静默失败。
// 所以统一在「DSH 拉起前」清一遍：此时任何 watch_loop.py 都是上一轮的遗留，
// 杀掉后由 DSH 正常拉起唯一一个，加载的也是最新代码。
//
// 用法：node scripts/kill-stale-pet-watch.mjs [--dry]
import { execFileSync } from 'node:child_process'
import { EXE } from './lib-exe.mjs';

const dry = process.argv.includes('--dry')
const PS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']
const LIST =
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'watch_loop[.]py' } | ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)\" }"
const KILL =
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'watch_loop[.]py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

let out = ''
try {
  out = execFileSync(EXE('powershell.exe'), [...PS, LIST], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
} catch (error) {
  console.error('  ✗ 查询 pet-watch 进程失败：' + String(error?.message ?? error).slice(0, 160))
  process.exit(1)
}

const rows = String(out)
  .split(/\r?\n/)
  .filter((line) => line.trim() !== '')
  .map((line) => {
    const [pid, parent, ...rest] = line.split('\t')
    return { pid: Number(pid), parent: Number(parent), cmd: rest.join('\t') }
  })
  .filter((row) => Number.isFinite(row.pid) && row.pid > 0)

if (rows.length === 0) {
  console.log('  - 无遗留 pet-watch')
  process.exit(0)
}
for (const row of rows) {
  console.log(`  ${dry ? '将结束' : '结束'} pid=${row.pid} parent=${row.parent} ${row.cmd.trim().slice(0, 90)}`)
}
if (dry) {
  console.log(`  （预演，共 ${rows.length} 个，未动）`)
  process.exit(0)
}

try {
  execFileSync(EXE('powershell.exe'), [...PS, KILL], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
} catch (error) {
  console.error('  ✗ 结束进程失败：' + String(error?.message ?? error).slice(0, 160))
  process.exit(1)
}
console.log(`  ✓ 已清理 ${rows.length} 个遗留 pet-watch（DSH 拉起后会重新起一个）`)
