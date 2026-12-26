#!/usr/bin/env node
// check-daemon-host.mjs —— 宿主心跳体检 + 自愈（"谁来看住看门狗"的那一层）
//
// 为什么需要它：8 个守护现在共用一个宿主进程。宿主**崩了**不怕（start-daemon-host.bat 5 秒重拉），
// 怕的是宿主**卡住但不退出**——那时 worker 还活着但调度停摆，而宿主内部没有任何东西能发现自己卡住。
// 所以体检必须放在宿主之外：这里由 unified-watchdog-supervisor 的定时作业每 5 分钟调一次。
//
// 判定（纯函数 judge，可自检）：
//   - 状态文件不存在 + 锁文件不存在      → 宿主从没起来过 → 拉起
//   - 状态文件不存在 + 锁 pid 还活着且新鲜 → 宿主正在启动 → 不打扰
//   - 状态文件的 updatedAt 超过 12 分钟  → 判定卡死 → 杀掉重拉
//   - 状态新鲜但 pid 已死                → 判定崩溃 → 直接重拉
//   - 其余                              → ok
//
// 用法：node scripts/check-daemon-host.mjs [--dry-run] [--selftest]
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const STATE = path.join(ROOT, 'state');
const STATUS = path.join(STATE, 'daemon-host-status.json');
const LOCK = path.join(STATE, 'daemon-host.lock');
const LOG = path.join(ROOT, 'logs', 'daemon-host.log');
const BAT = path.join(ROOT, 'start-daemon-host.bat');

const STALE_MS = Number(process.env.DAEMON_HOST_STALE_MS || 12 * 60_000);
const BOOT_GRACE_MS = 3 * 60_000;

function log(line) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  try { fs.appendFileSync(LOG, `[${ts}] [heal] ${line}\n`, 'utf8'); } catch {}
}

export function judge({ hasStatus, ageMs, alive, hasLock, lockAlive, lockAgeMs, staleMs = STALE_MS, graceMs = BOOT_GRACE_MS }) {
  if (!hasStatus && !hasLock) return 'restart';
  if (!hasStatus) {
    if (lockAlive && lockAgeMs < graceMs) return 'ok'; // 正在启动
    return 'restart';
  }
  if (!alive) return 'restart';
  if (ageMs > staleMs) return 'restart-hung';
  return 'ok';
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

/* ── bridge-daemon 不归 daemon-host 管，由这一层确保存活 ─────────────────────
 * 2026-12-23 实测：把 bridge-daemon 登记进 daemons.json 后，status 报 running、
 * 实际没有任何独立进程（host 用 worker_threads 起 worker，worker 的 process.pid
 * 就是宿主 pid，bridge-daemon 于是把宿主 pid 写进了 state/bridge-daemon.pid），
 * 杀掉守护后 22 秒无人补起。所以单独在这里判活 + 拉起，粒度和宿主体检一样是 5 分钟。
 */
const DAEMON_PID = path.join(STATE, 'bridge-daemon.pid');
const DAEMON_SCRIPT = path.join(ROOT, 'scripts', 'bridge-daemon.mjs');

function readBridgeDaemonPid() {
  try { return Number(fs.readFileSync(DAEMON_PID, 'utf8').trim()) || 0; } catch { return 0; }
}

function hostPid() {
  try { return Number(JSON.parse(fs.readFileSync(STATUS, 'utf8')).hostPid) || 0; } catch { return 0; }
}

/**
 * pid 文件里那个 pid 能不能当「守护在跑」用。0 = 不能用（没写 / 写的是宿主 pid）。
 * 宿主 pid 的情况就是 2026-12-23 那个 bug 的残留：worker_threads 里 process.pid 是宿主，
 * 留着它会让判活永远看到「有人活着」，守护死了也补不起来。抽成纯函数是为了能自检。
 */
export function daemonPidVerdict({ raw, hostPid: hp }) {
  const pid = Number(raw) || 0;
  if (!pid) return 0;
  if (Number(hp) && pid === Number(hp)) return 0;
  return pid;
}

function ensureBridgeDaemon(dry) {
  const raw = readBridgeDaemonPid();
  const pid = daemonPidVerdict({ raw, hostPid: hostPid() });
  if (pid && pidAlive(pid)) return { state: 'running', pid };
  if (dry) return { state: 'would-start', pid: raw };
  try {
    const p = spawn(process.execPath, [DAEMON_SCRIPT, '--serve'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: ROOT });
    p.unref();
    log(`bridge-daemon 不在（pid 文件=${raw || '无'}），已拉起`);
    return { state: 'started', pid: raw };
  } catch (e) {
    log(`bridge-daemon 拉起失败：${e.message}`);
    return { state: 'start-failed', pid: raw, error: e.message };
  }
}


function readHostInfo() {
  const out = { hasStatus: false, ageMs: Infinity, alive: false, pid: 0, hasLock: false, lockAlive: false, lockAgeMs: Infinity };
  try {
    const j = JSON.parse(fs.readFileSync(STATUS, 'utf8'));
    out.hasStatus = true;
    out.pid = Number(j.hostPid) || 0;
    out.ageMs = Date.now() - Date.parse(j.updatedAt || j.startedAt || 0);
    out.alive = out.pid ? pidAlive(out.pid) : false;
    out.workers = j.workers ? Object.keys(j.workers).length : 0;
    out.rssMB = j.rssMB;
  } catch {}
  try {
    const raw = fs.readFileSync(LOCK, 'utf8').trim();
    const pid = Number(raw.split(/\s+/)[0]);
    out.hasLock = true;
    out.lockPid = pid;
    out.lockAlive = pid ? pidAlive(pid) : false;
    out.lockAgeMs = Date.now() - fs.statSync(LOCK).mtimeMs;
  } catch {}
  return out;
}

const argv = process.argv.slice(2);

if (argv.includes('--selftest')) {
  const cases = [
    ['没状态没锁 → 拉', { hasStatus: false, hasLock: false, alive: false }, 'restart'],
    ['没状态，锁活着且新鲜 → 不打扰', { hasStatus: false, hasLock: true, lockAlive: true, lockAgeMs: 5000 }, 'ok'],
    ['没状态，锁活着但很旧 → 拉', { hasStatus: false, hasLock: true, lockAlive: true, lockAgeMs: 999999 }, 'restart'],
    ['状态新鲜 + 活着 → ok', { hasStatus: true, alive: true, ageMs: 30000, hasLock: true }, 'ok'],
    ['状态新鲜 + 死了 → 拉', { hasStatus: true, alive: false, ageMs: 30000, hasLock: true }, 'restart'],
    ['状态 30 分钟没更新 + 活着 → 判卡死', { hasStatus: true, alive: true, ageMs: 30 * 60000, hasLock: true }, 'restart-hung'],
    ['状态 11 分钟没更新 + 活着 → 还等一轮', { hasStatus: true, alive: true, ageMs: 11 * 60000, hasLock: true }, 'ok'],
  ];
  let pass = 0;
  for (const [label, input, want] of cases) {
    const got = judge(input);
    const ok = got === want;
    if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} → ${got}`);
  }

  // daemon-pid 判据：pid 文件写成宿主 pid 必须当无效（2026-12-23 worker_threads 那个坑）
  const pidCases = [
    ['守护 pid 正常', { raw: '16932', hostPid: 5296 }, 16932],
    ['pid 文件写成宿主 pid → 判无效', { raw: '5296', hostPid: 5296 }, 0],
    ['pid 文件空 → 判无效', { raw: '', hostPid: 5296 }, 0],
    ['没有宿主 pid 可比对 → 照用', { raw: '16932', hostPid: 0 }, 16932],
  ];
  for (const [label, input, want] of pidCases) {
    const got = daemonPidVerdict(input);
    const ok = got === want;
    if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} → ${got}`);
  }
  const total = cases.length + pidCases.length;
  console.log(`selftest ${pass}/${total}`);
  process.exit(pass === total ? 0 : 1);
}

const info = readHostInfo();
const verdict = judge(info);
const dry = argv.includes('--dry-run');

if (verdict === 'ok') {
  const bd = ensureBridgeDaemon(dry);
  const bdText = bd.state === 'running' ? `running(${bd.pid})` : bd.state + (bd.error ? `(${bd.error})` : '');
  console.log(`ok host=${info.pid} age=${Number.isFinite(info.ageMs) ? Math.round(info.ageMs / 1000) + 's' : '?'} workers=${info.workers ?? '?'} bridge-daemon=${bdText}`);
  process.exit(0);
}

log(`判定 ${verdict}：pid=${info.pid || '?'} age=${Number.isFinite(info.ageMs) ? Math.round(info.ageMs / 1000) + 's' : '?'} alive=${info.alive}`);
if (dry) {
  console.log(`dry-run: 会执行 ${verdict}（未动手）`);
  process.exit(0);
}

if (info.alive && info.pid) {
  log(`杀掉疑似卡死的宿主 pid=${info.pid}`);
  try { process.kill(info.pid); } catch (e) { log(`kill 失败：${e.message}`); }
  await new Promise((r) => setTimeout(r, 1500));
  if (pidAlive(info.pid)) {
    try { spawn(EXE('taskkill'), ['/PID', String(info.pid), '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
}

try {
  try { fs.unlinkSync(LOCK); } catch {}
  const p = spawn('cmd', ['/c', `"${BAT}"`], { detached: true, stdio: 'ignore', windowsHide: true, cwd: ROOT });
  p.unref();
  log(`已通过 start-daemon-host.bat 重新拉起宿主`);
  console.log('restarted');
} catch (e) {
  log(`拉起失败：${e.message}`);
  console.error(`拉起失败：${e.message}`);
  process.exit(1);
}
