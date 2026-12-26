#!/usr/bin/env node
// heartbeat-lib.js — 「常驻守护还活着吗」的只读判定（2026-11-20）。
//
// 补的盲区：bridge-daemon 有自愈循环，但 dsh-guard / config-guard / wake-guard /
// watchdog 这些守护「自己死了没人知道」——母进程不查、日志是事件型（只在异常时写，
// 正常十几小时不吐一行），看 mtime 会全判死。这里改成读各守护 .lock 里的 PID，
// 用 process.kill(pid,0) 判活：实测 Windows 上活=成功/EPERM、死=ESRCH（见日志）。
//
// 复用 butler 既有 L3 待拍板 + knownL3Ids 降噪，不新增常驻、不建定时任务、不重启任何守护。
// 判定逻辑只此一处（经验「判定器必须合流」），CLI 与 butler 都引这份。
//
// 用法：
//   node scripts/heartbeat-audit.mjs [--json]
//   import { auditHeartbeats, DEFAULT_GUARDS } from './heartbeat-lib.js'

import { EXE } from './lib-exe.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');

/** 必须常驻的守护。script 字段用于命令行交叉验证（防 PID 复用冒名）。 */
export const DEFAULT_GUARDS = [
  { id: 'dsh-guard', label: 'DSH 守护', lock: 'dsh-guard.lock', script: 'dsh-guard.mjs' },
  { id: 'config-guard', label: '配置守卫', lock: 'config-guard.lock', script: 'config-guard.mjs' },
  { id: 'wake-guard', label: '唤醒守卫', lock: 'wake-guard.lock', script: 'wake-guard.mjs' },
  { id: 'port-watchdog', label: '端口看门狗', lock: 'watchdog.lock', script: 'dsh-port-watchdog.mjs' },
  { id: 'bridge', label: '桥接主进程', lock: 'bridge.lock', script: 'bridge.js' },
];

/**
 * 进程判活（Windows + POSIX 通用）。返回 true = 活着。
 * ESRCH = 进程不存在（真死）；EPERM = 存在但无权发信号（算活）；其余错误保守算活，避免误报。
 * 可注入 aliveFn 便于测试（纯函数纪律）。
 */
export function processAlive(pid, aliveFn = defaultAlive) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  return !!aliveFn(pid);
}

function defaultAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; } // ESRCH/EINVAL → 死；EPERM → 活
}

/** 尽力读进程命令行（Windows wmic，POSIX /proc）。读不到返回 ''，调用方须能容忍。 */
export function commandLineOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(EXE('wmic'), ['process', 'where', `ProcessId=${pid}`, 'get', 'CommandLine'],
        { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      return String(out || '').trim();
    } catch { return ''; } // wmic 被禁/超时 → 跳过交叉验证，不误报
  }
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); }
  catch { return ''; }
}

/**
 * 检查单个守护。opts:
 *   stateDir   状态目录（默认仓库 state/，测试可注入临时目录）
 *   now        当前毫秒时间戳（测试注入）
 *   aliveFn    进程判活函数（测试注入）
 *   cmdFn      命令行读取函数（测试注入，返回 '' 则跳过交叉验证）
 *   verifyCmd  是否做命令行交叉验证（默认 true，软校验）
 * 返回 { id, label, pid, alive, lockAgeSec, expected, suspicious, reason }
 */
export function checkGuardian(g, opts = {}) {
  const stateDir = opts.stateDir || STATE;
  const now = opts.now ?? Date.now();
  const aliveFn = opts.aliveFn || defaultAlive;
  const cmdFn = opts.cmdFn || commandLineOf;
  const verifyCmd = opts.verifyCmd !== false;
  const lockPath = path.join(stateDir, g.lock);
  const out = { id: g.id, label: g.label, pid: 0, alive: false, lockAgeSec: -1, expected: true, suspicious: false, reason: '' };

  let raw;
  try { raw = fs.readFileSync(lockPath, 'utf8').trim(); }
  catch (e) {
    out.reason = e && e.code === 'ENOENT' ? '无锁文件（守护未启动过或已正常退出）' : `锁文件读取失败：${e?.code || e}`;
    return out;
  }
  const pid = Number(raw);
  if (!Number.isInteger(pid) || pid <= 0) {
    out.reason = `锁文件内容非 PID：${raw.slice(0, 40)}`;
    return out;
  }
  out.pid = pid;
  try { out.lockAgeSec = Math.max(0, Math.round((now - fs.statSync(lockPath).mtimeMs) / 1000)); } catch {}

  if (!processAlive(pid, aliveFn)) {
    out.reason = `PID ${pid} 已不存在（锁文件是启动时留下的僵锁）`;
    return out;
  }
  out.alive = true; // PID 活着 = 守护在跑（主判据）
  out.reason = `PID ${pid} 存活`;

  // 软交叉验证：能读到命令行且明确不含脚本名 → 标可疑（PID 可能被别的进程复用）；读不到则跳过，不误报。
  if (verifyCmd && g.script) {
    const cmd = cmdFn(pid);
    if (cmd && !cmd.includes(g.script)) {
      out.suspicious = true;
      out.reason = `PID ${pid} 存活但命令行不含 ${g.script}（疑似 PID 复用，需人工确认）`;
    }
  }
  return out;
}

/**
 * 批量巡检。返回 { at, allAlive, deadIds, suspects, items, summary }。
 * 纯函数：不写盘、不重启、不改任何守护状态。
 */
export function auditHeartbeats(guards = DEFAULT_GUARDS, opts = {}) {
  const items = guards.map((g) => checkGuardian(g, opts));
  const dead = items.filter((x) => !x.alive);
  const suspects = items.filter((x) => x.alive && x.suspicious);
  return {
    at: opts.now ?? Date.now(),
    allAlive: dead.length === 0 && suspects.length === 0,
    deadIds: dead.map((x) => x.id),
    suspects: suspects.map((x) => x.id),
    items,
    summary: {
      total: items.length,
      alive: items.length - dead.length,
      dead: dead.length,
      suspicious: suspects.length,
    },
  };
}

/** 人读一行摘要（供 butler check detail / 控制台）。 */
export function describeHeartbeat(audit) {
  const alive = audit.items.filter((x) => x.alive && !x.suspicious).length;
  const parts = [`守护心跳 ${alive}/${audit.summary.total}`];
  if (audit.deadIds.length) parts.push(`已死：${audit.deadIds.join('、')}`);
  if (audit.suspects.length) parts.push(`可疑：${audit.suspects.join('、')}`);
  if (!parts[1]) parts.push('全部存活 · 不自动重启（守护各自负责自愈）');
  return parts.join(' ｜ ');
}

// ── 直接执行时的 CLI（唯一副作用：打印） ──────────────────────────────────
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const asJson = process.argv.includes('--json');
  const audit = auditHeartbeats();
  if (asJson) console.log(JSON.stringify(audit, null, 2));
  else {
    console.log(describeHeartbeat(audit));
    for (const it of audit.items) {
      const flag = it.alive ? (it.suspicious ? '⚠' : '✓') : '✗';
      console.log(`  ${flag} ${it.label.padEnd(10)} pid=${String(it.pid || '-').padEnd(7)} ${it.reason}`);
    }
  }
  process.exitCode = audit.allAlive ? 0 : 1;
}
