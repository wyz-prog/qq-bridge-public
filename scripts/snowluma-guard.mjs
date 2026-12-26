#!/usr/bin/env node
/**
 * SnowLuma 守护（2026-12-19）
 *
 * 为什么要有：12-19 12:14 SnowLuma 进程无声没了（日志停在 12:14:28 的 get_status，
 * 没有报错、没有 shutdown 行），3001 端口随之消失；桥从 12:24 起 1006 重连 145 次，
 * 她整段时间「来 QQ 找老大」都发不出去。之前确实有守护任务（QQBridge-HealthWatch /
 * QQBridge-Autonomous-Watchdog），但两个都是 Disabled，12-17 那次跑出 0xFFFFFFFF 之后就没人管了。
 *
 * 这个守护只做一件事，每分钟一次：
 *   - 正常（1 个实例 + 3001 在听）→ 直接退出 0；
 *   - 不正常 → 先杀 launcher.bat 的 cmd 父进程（否则它会把 node 补位成多实例抢 hook pipe），
 *     再杀所有 SnowLuma node，然后用官方 start-hidden.vbs 起一个，14 秒后复查；
 *   - 30 分钟内最多重启 3 次，防抖；每次动作写 state/snowluma-guard.log。
 *
 * 退出码：0 正常 / 已修复；2 起不来；3 触发防抖跳过。
 */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXE } from '../src/lib-exe.mjs';

const ROOT = '/srv/\SnowLuma\\snowluma';
const VBS = join(ROOT, 'start-hidden.vbs');
const STATE = '/srv/\qq-bridge\\state';
const LOG = join(STATE, 'snowluma-guard.log');
const STATE_FILE = join(STATE, 'snowluma-guard.json');
const PORT = 3001;
const MAX_RESTARTS = 3;
const WINDOW_MS = 30 * 60 * 1000;
/* 单实例闸（2026-12-19）：计划任务每分钟起一个，而每轮最多要 14 秒复查 + 若干次
 * execFileSync(powershell)。实测 17:37~17:49 之间叠了 6~8 个实例，各自都执行
 * 「先杀 launcher、再杀所有 SnowLuma node、再起一个」——互相把对方刚拉起的实例杀掉，
 * 于是 3000/3001 反复消失、桥接 1006 断连、QQ 收发全废（guard 自己的日志里
 * 「已恢复」和「杀 snowluma node」交替刷）。锁文件里存 pid，进程已死即视为过期。 */
const LOCK_FILE = join(STATE, 'snowluma-guard.lock');

function acquireLock() {
  try {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim());
    if (pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0); // 只探活，不发信号
        return pid; // 有活实例
      } catch {
        /* 持锁进程已退出：当成过期锁，接管 */
      }
    }
  } catch {
    /* 锁不存在 */
  }
  try {
    writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  } catch {
    return null; // 写不进锁就当拿到，宁可多跑一次也不要完全不跑
  }
  process.on('exit', () => {
    try {
      if (readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) unlinkSync(LOCK_FILE);
    } catch {
      /* 已被别人接管 */
    }
  });
  return null;
}

function log(line) {
  try {
    mkdirSync(STATE, { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch {
    /* 日志写不进去不影响守护 */
  }
}

/** SnowLuma 的 node 进程（按可执行文件路径认，不按命令行猜）。 */
function nlInstances() {
  const out = execFileSync(EXE('powershell.exe'), [
    '-NoProfile', '-Command',
    "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '/srv/\SnowLuma*' } | ForEach-Object { \"$($_.Id)\" }",
  ], { encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function portUp() {
  const out = execFileSync(EXE('powershell.exe'), [
    '-NoProfile', '-Command',
    `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count`,
  ], { encoding: 'utf8', windowsHide: true });
  return Number(out.trim()) > 0;
}

/** launcher.bat 的 cmd 父进程：node 死了它会补位，必须先杀它。 */
function launcherPids() {
  const out = execFileSync(EXE('powershell.exe'), [
    '-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | Where-Object { $_.CommandLine -match 'SnowLuma' } | ForEach-Object { $_.ProcessId }",
  ], { encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function kill(pid) {
  try {
    execFileSync(EXE('taskkill.exe'), ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { restarts: [] };
  }
}

function saveState(s) {
  try {
    writeFileSync(STATE_FILE, JSON.stringify(s), 'utf8');
  } catch {
    /* 记不住就下次再记 */
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const holder = acquireLock();
  if (holder) {
    log(`已有实例在跑（pid=${holder}），本轮跳过`);
    return 0;
  }
  const inst = nlInstances();
  const up = portUp();
  if (inst.length === 1 && up) {
    return 0;
  }
  log(`异常：instances=${inst.length} listen3001=${up ? 1 : 0}`);

  const st = readState();
  const now = Date.now();
  st.restarts = (st.restarts ?? []).filter((t) => now - t < WINDOW_MS);
  if (st.restarts.length >= MAX_RESTARTS) {
    log(`防抖：30 分钟内已重启 ${st.restarts.length} 次，本轮跳过`);
    return 3;
  }

  for (const pid of launcherPids()) {
    log(`杀 launcher cmd=${pid}`);
    kill(pid);
  }
  for (const pid of nlInstances()) {
    log(`杀 snowluma node=${pid}`);
    kill(pid);
  }
  await sleep(2000);
  if (!existsSync(VBS)) {
    log('找不到 start-hidden.vbs，起不来');
    return 2;
  }
  spawn(EXE('wscript.exe'), ['//B', '//NoLogo', VBS], { detached: true, stdio: 'ignore', windowsHide: true }).unref?.();
  st.restarts.push(now);
  saveState(st);

  for (let i = 0; i < 7; i++) {
    await sleep(2000);
    const a = nlInstances();
    const b = portUp();
    if (a.length === 1 && b) {
      log(`已恢复：instances=1 listen3001=1（第 ${i + 1} 次复查）`);
      return 0;
    }
  }
  log('14 秒内没恢复：instances/port 仍不对，可能需要人工扫码');
  return 2;
}

main().then((code) => process.exit(code)).catch((err) => {
  log(`守护自身异常：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
});
