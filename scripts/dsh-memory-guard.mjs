// DSH host 内存守护（2026-12-10）：在 V8 堆撞到 4GB 崩线前，空闲时主动换进程。
//
// 背景：DSH Desktop（Electron）host 进程反复 JS heap OOM（exit 134）。社区实测确认：
//   · host V8 堆默认约 4GiB，持有多会话 transcript working set，GC 降到 ~3.67GB 后仍 abort；
//   · NODE_OPTIONS=--max-old-space-size 在打包 Electron 里被剥离，对 host 无效（已在 guard 回退）。
// 因此走「内存阈值 + 空闲」主动重启：走现有 restart-dsh-when-idle.mjs 安全链路，不硬杀。
//
// 铁律：
//   1. 只在空闲（最近 N 分钟无有意义活动）时重启，绝不截断在途回合；
//   2. 冷却窗口防抖，重启后 15 分钟内不再因内存触发；
//   3. 默认可通过 state/dsh-memory-guard.off 关闭；--dry-run 只报不动作；
//   4. 顶层零副作用；所有异常转成结论，不抛。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const OFF_FLAG = path.join(STATE, 'dsh-memory-guard.off');
const STATE_FILE = path.join(STATE, 'dsh-memory-guard.json');
const RESTART = path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs');
const LOG = path.join(ROOT, 'logs', 'dsh-memory-guard.log');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const THRESHOLD_MB = Math.max(512, Number(argOf('--threshold-mb', 2400)) || 2400);
const CRITICAL_MB = Math.max(THRESHOLD_MB + 100, Number(argOf('--critical-mb', 3600)) || 3600);
const IDLE_MIN = Math.max(1, Number(argOf('--idle-min', 5)) || 5);
const COOLDOWN_MS = Math.max(60_000, Number(argOf('--cooldown-ms', 5 * 60_000)) || 5 * 60_000);
const DRY = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force'); // 忽略空闲判定（仅供手工，默认不用）

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  try { fs.appendFileSync(LOG, line + '\n', 'utf8'); } catch { /* ignore */ }
  console.log(line);
}

/** 读 DSH 各进程内存(MB)，返回最大值。
 *  2026-12-11 修正：原版只取 WorkingSet64。Windows 在内存压力下会 trim 工作集，
 *  同一进程实测 WS 636MB / Private 917MB；12-10 那次 host 堆已到 3.9GB，守护却只报 45~242MB，
 *  阈值/紧急线全部失能。改为取 max(WorkingSet64, PrivateMemorySize64)，Private 是提交量不受换页影响。 */
function biggestDshMB() {
  try {
    const out = execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | ForEach-Object { [Math]::Max($_.WorkingSet64, $_.PrivateMemorySize64) } | Measure-Object -Maximum).Maximum"
    ], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    const mb = Number(String(out).trim()) / (1024 * 1024);
    return Number.isFinite(mb) && mb > 0 ? mb : 0;
  } catch { return 0; }
}

/** 最近一次有意义活动距今多少分钟——复用 guard 的语义：桥日志 + 会话文件 mtime 取最大。 */
function idleMinutes() {
  let latest = 0;
  try {
    const logs = fs.readdirSync(path.join(ROOT, 'logs')).filter((f) => /bridge|autonomous-scheduler/.test(f) && f.endsWith('.log'));
    for (const f of logs) {
      const m = fs.statSync(path.join(ROOT, 'logs', f)).mtimeMs;
      if (m > latest) latest = m;
    }
  } catch { /* ignore */ }
  try {
    const sd = path.join(ROOT, 'state');
    for (const f of fs.readdirSync(sd)) {
      if (/session|sess/.test(f)) {
        const m = fs.statSync(path.join(sd, f)).mtimeMs;
        if (m > latest) latest = m;
      }
    }
  } catch { /* ignore */ }
  return latest > 0 ? (Date.now() - latest) / 60_000 : 0;
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function writeState(st) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function main() {
  if (fs.existsSync(OFF_FLAG)) {
    log(`关闭开关存在（${OFF_FLAG}）→ 跳过`);
    process.exit(0);
  }
  const mb = biggestDshMB();
  const idle = idleMinutes();
  const st = readState();
  const since = st.lastRestartAt ? Date.now() - Number(st.lastRestartAt) : Infinity;
  const cooling = since < COOLDOWN_MS;
  const over = mb >= THRESHOLD_MB;
  // 紧急线：V8 堆上限约 4GB（指针压缩锁死），到 3600MB 后加载期峰值几秒内就会 OOM。
  // 此时「等空闲」和「等冷却」都比主动换进程更糟——崩溃会丢在途回合，安全重启不会。
  const critical = mb >= CRITICAL_MB;
  const idleEnough = FORCE || critical || idle >= IDLE_MIN;

  log(`巡检：最大进程 ${mb.toFixed(0)}MB（阈值 ${THRESHOLD_MB}${critical ? ` / 紧急 ${CRITICAL_MB}` : ''}）｜空闲 ${idle.toFixed(1)}min（需 ${IDLE_MIN}）｜冷却 ${cooling && !critical ? Math.round(since / 1000) + 's' : '无'}`);

  if (!over) { writeState({ ...st, lastCheckAt: Date.now(), lastMB: mb }); process.exit(0); }
  if (!idleEnough) {
    log(`⚠️ 内存超阈但有活动（${idle.toFixed(1)}min < ${IDLE_MIN}min）→ 不重启，等空闲`);
    writeState({ ...st, lastCheckAt: Date.now(), lastMB: mb, lastSkipReason: 'busy' });
    process.exit(0);
  }
  if (cooling && !critical) {
    log(`内存超阈且空闲，但冷却中（${Math.round(since / 1000)}s < ${COOLDOWN_MS / 1000}s）→ 跳过`);
    writeState({ ...st, lastCheckAt: Date.now(), lastMB: mb, lastSkipReason: 'cooldown' });
    process.exit(0);
  }

  const reason = critical
    ? `紧急：DSH host 内存 ${mb.toFixed(0)}MB ≥ ${CRITICAL_MB}MB（跳过空闲/冷却，避免必然 OOM）`
    : `DSH host 内存 ${mb.toFixed(0)}MB ≥ ${THRESHOLD_MB}MB，空闲 ${idle.toFixed(1)}min`;
  if (DRY) {
    log(`[dry-run] 满足重启条件：${reason} → 未真重启`);
    process.exit(0);
  }

  log(`触发空闲换进程：${reason}`);
  const child = spawn(process.execPath, [RESTART, '--force'], {
    cwd: ROOT, windowsHide: true, stdio: 'ignore', detached: true
  });
  child.unref();
  writeState({ ...st, lastCheckAt: Date.now(), lastMB: mb, lastRestartAt: Date.now(), lastRestartReason: reason, lastRestartPid: child.pid });
  log(`已挂起安全重启（pid ${child.pid}），走 restart-dsh-when-idle 空闲链路`);
}

main();
