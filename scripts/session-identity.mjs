#!/usr/bin/env node
/**
 * session-identity.mjs — 不依赖宿主注入 sid 的"本地会话身份"（2026-12-12）
 *
 * 问题：三个 agent 共用工作区，coord 台账按 ws 记账，而两个会话可能同名（都叫 qq-bridge）。
 * 宿主（Trae / 豆包）不一定注入 COORD_SID，于是 release 只能按本地心跳记录或人肉 --owner。
 *
 * 社区口径：
 *   · 锁的 owner 必须记「PID + 进程启动时间」，只记 PID 会被 PID 复用骗过
 *     （cline / filelock 的 is_lock_held_by_us 都是 pid+hostname+start token）；
 *   · Linux 启动时间 = /proc/<pid>/stat 第 22 字段；Windows = Win32_Process.CreationDate；
 *   · 回收不能只凭"超时"（CVE-2026-112935：只按 mtime 判 stale 会误杀活锁）。
 *
 * 做法：用**进程祖先锚点**认会话——同一宿主窗口里的多次调用，祖父进程（终端宿主）相同；
 * Trae 与豆包是两个宿主进程，锚点自然不同。会话文件落 state/lease-sessions/<sid>.json：
 *   { sid, anchorPid, anchorStart, ws, createdAt, updatedAt, files: [] }
 * 判活 = anchorPid 存活 且 启动时间一致（拿不到启动时间时退化为存活）。
 */

import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const IS_WIN = process.platform === 'win32';

/** 进程存活判定；EPERM = 进程存在但无权限（filelock/tracker 的共同口径：算活）。 */
export function procAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

/** 进程启动时间（字符串 token，用于防 PID 复用）；拿不到返回 ''。 */
export function procStart(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    if (IS_WIN) {
      const r = spawnSync(EXE('powershell'), ['-NoProfile', '-Command',
        `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${n}" -ErrorAction SilentlyContinue; if($p){$p.CreationDate.ToFileTime()}`],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 });
      return (r.stdout || '').trim();
    }
    const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
    // comm 可能含空格/括号，按最后一个 ')' 之后切
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return rest[19] || '';                     // 第 22 字段 starttime
  } catch { return ''; }
}

/** 直接父进程 pid（拿不到返回 0）。 */
export function parentOf(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return 0;
  try {
    if (IS_WIN) {
      const r = spawnSync(EXE('powershell'), ['-NoProfile', '-Command',
        `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${n}" -ErrorAction SilentlyContinue; if($p){$p.ParentProcessId}`],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 });
      return Number((r.stdout || '').trim()) || 0;
    }
    const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
  } catch { return 0; }
}

/** 会话锚点：祖父进程（同一宿主窗口里稳定），一次进程调用同时拿 pid 与启动时间。 */
export function anchorOf(ppid = process.ppid) {
  if (IS_WIN) {
    // 一次 PowerShell 拿到：父进程 pid、祖父 pid、祖父 CreationDate（=启动时间 token）。
    // 单次调用约 250ms，只在 guard/release 时走一次，不拖慢 status。
    const r = spawnSync(EXE('powershell'), ['-NoProfile', '-Command',
      `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number(ppid)}" -ErrorAction SilentlyContinue; ` +
      'if($p){ $g=$p.ParentProcessId; "G=$g"; if($g){ $gp=Get-CimInstance Win32_Process -Filter "ProcessId=$g" -ErrorAction SilentlyContinue; if($gp){ "GS=" + $gp.CreationDate.ToFileTime() } } }'],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const g = (String(r.stdout || '').match(/^G=(\d+)/m) || [])[1];
    const gs = (String(r.stdout || '').match(/^GS=(\d+)/m) || [])[1] || '';
    const anchorPid = Number(g) || Number(ppid) || 0;
    return { anchorPid, anchorStart: anchorPid === Number(g) ? gs : (anchorPid ? procStart(anchorPid) : '') };
  }
  const gp = parentOf(ppid);
  const anchorPid = gp || ppid || 0;
  return { anchorPid, anchorStart: anchorPid ? procStart(anchorPid) : '' };
}

const sessionDir = (root) => path.join(root, 'state', 'lease-sessions');

/** 锚点是否还活着（且没被 PID 复用）。 */
export function anchorAlive(rec) {
  if (!rec || !rec.anchorPid) return false;
  if (!procAlive(rec.anchorPid)) return false;
  if (!rec.anchorStart) return true;           // 旧记录没存启动时间：只好认存活
  const now = procStart(rec.anchorPid);
  return !now || now === rec.anchorStart;      // 拿不到就宽放（宁可少杀）
}

/**
 * 找/建本地会话身份。
 * @param {{root:string, ws:string, sidHint?:string}} o
 * @returns {{sid:string, source:'env'|'file'|'new'|'off', rec?:object}}
 */
export function resolveSession({ root, ws, sidHint = '' }) {
  if (sidHint) return { sid: sidHint, source: 'env' };
  if (process.env.SESSION_IDENTITY === 'off') return { sid: '', source: 'off' };
  const dir = sessionDir(root);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* 首次 */ }
  const anchor = anchorOf();
  for (const n of names) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (rec.ws !== ws) continue;
    if (rec.anchorPid !== anchor.anchorPid) continue;
    if (rec.anchorStart && anchor.anchorStart && rec.anchorStart !== anchor.anchorStart) continue;
    return { sid: rec.sid, source: 'file', rec };
  }
  const rnd = Math.random().toString(36).slice(2, 6);
  const sid = `loc-${anchor.anchorPid}-${anchor.anchorStart || '0'}-${rnd}`;
  const rec = { sid, anchorPid: anchor.anchorPid, anchorStart: anchor.anchorStart, ws, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), files: [] };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify(rec, null, 2));
  } catch { /* fail-open：落不了盘就退化成一次性 sid */ }
  return { sid, source: 'new', rec };
}

/** 会话持有过哪些文件（release 兜底用）；顺带刷新 updatedAt。 */
export function touchSession(root, sid, files = []) {
  if (!sid) return;
  const p = path.join(sessionDir(root), `${sid}.json`);
  try {
    const rec = JSON.parse(fs.readFileSync(p, 'utf8'));
    rec.updatedAt = new Date().toISOString();
    if (files.length) rec.files = [...new Set([...(rec.files || []), ...files])];
    fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  } catch { /* 没有记录就算了 */ }
}

/** 读某个 sid 的会话记录（prune 用）。 */
export function readSession(root, sid) {
  try { return JSON.parse(fs.readFileSync(path.join(sessionDir(root), `${sid}.json`), 'utf8')); } catch { return null; }
}

export function sessionsDir(root) { return sessionDir(root); }
export function hostTag() { return os.hostname(); }
