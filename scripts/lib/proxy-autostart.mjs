#!/usr/bin/env node
// 代理自启（2026-12-19）：老大经常忘开代理，直连 GitHub 又会被 reset。
// 所以失败时自己把客户端拉起来、等端口就绪，不再要求"人记得开"。
//
// 只做两件事：探端口、必要时拉起一次。不判断代理本身是否可用（那由调用方的 git 判定）。
// 入口用 DSH_FASTSURF_EXE 覆盖：换机器/换客户端不必改代码。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { EXE } from '../lib-exe.mjs';

export const FASTSURF_EXE = process.env.DSH_FASTSURF_EXE || '/srv/\Apps\\FastSurf\\FastSurf.exe';

export function portOpen(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok) => { try { sock.destroy(); } catch { /* 已关 */ } resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

const sleepMs = (ms) => new Promise((res) => setTimeout(res, ms));

// 2026-12-22 修「桌面窗口闪两下就没」：原来只要端口没监听就 spawn 一次 FastSurf，且
// windowsHide: false —— 那是个 GUI 客户端，每拉一次桌面就闪一个窗口；mirror-push 每次推
// 都可能走到这里，实测 3 分钟内 FastSurf 被拉起 3 次（父进程一个个都是短命的 launcher）。
// 三条约束：①已经开着就绝不再拉（只等端口）②60 秒冷却，防同一轮狂拉 ③拉起时 hide。
const COOLDOWN_MS = 60_000;
const STAMP = path.join(os.tmpdir(), 'qq-bridge-proxy-autostart.json');

function readStamp() {
  try { return JSON.parse(fs.readFileSync(STAMP, 'utf8')) || {}; } catch { return {}; }
}
function writeStamp(obj) {
  try { fs.writeFileSync(STAMP, JSON.stringify(obj)); } catch { /* 写不进不影响主流程 */ }
}
function fastsurfRunning(exe) {
  try {
    const name = path.basename(exe);
    const r = spawnSync(EXE('tasklist'), ['/fi', `imagename eq ${name}`, '/fo', 'csv', '/nh'],
      { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(String(r.stdout || ''));
  } catch { return false; }
}

/** 确保代理端口可用：已监听直接返回；没监听就拉起客户端并轮询。 */
export async function ensureProxyReady(proxyUrl, { waitMs = 25000, exe = FASTSURF_EXE, log = console.log } = {}) {
  let u;
  try { u = new URL(proxyUrl); } catch { return { ok: false, why: `代理地址解析不了：${proxyUrl}` }; }
  const port = Number(u.port || 80);
  const host = u.hostname || '127.0.0.1';
  if (await portOpen(host, port)) return { ok: true, started: false, waitedMs: 0 };
  if (process.platform !== 'win32') return { ok: false, why: `${host}:${port} 未监听（非 Windows 不自启）` };
  if (!fs.existsSync(exe)) return { ok: false, why: `代理客户端不在这台机的 ${exe}（可设 DSH_FASTSURF_EXE 指定）` };

  // 2026-12-23 按用户要求关掉自动拉起：FastSurf 是 GUI 客户端，自动拉起必然弹窗抢焦点
  // （"桌面窗口闪两下就没"就是这么来的），用户手动开着它自己管。要恢复：设 DSH_PROXY_AUTOSTART=1。
  if (process.env.DSH_PROXY_AUTOSTART !== '1') {
    return {
      ok: false,
      why: `${host}:${port} 未监听；自动拉起已关闭（用户手动开 ${path.basename(exe)}，或设 DSH_PROXY_AUTOSTART=1）`,
    };
  }

  // 已经开着就别再拉：GUI 客户端多开一个就多闪一个窗口，而且会抢端口。
  if (fastsurfRunning(exe)) {
    log(`[mirror] 本机代理 ${host}:${port} 没监听，但 ${path.basename(exe)} 已在运行 → 只等端口，不再拉起`);
  } else {
    const st = readStamp();
    const last = Number(st.lastLaunchAt || 0);
    if (Date.now() - last < COOLDOWN_MS) {
      return { ok: false, why: `${Math.round((Date.now() - last) / 1000)}s 前刚拉过 ${path.basename(exe)}，冷却中（不重复弹窗）` };
    }
    log(`[mirror] 本机代理 ${host}:${port} 没监听，拉起 ${exe}（隐藏窗口）`);
    try {
      spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      writeStamp({ ...st, lastLaunchAt: Date.now(), exe });
    } catch (e) {
      return { ok: false, why: `拉起失败：${String(e?.message ?? e).slice(0, 120)}` };
    }
  }
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await sleepMs(600);
    if (await portOpen(host, port)) return { ok: true, started: true, waitedMs: Date.now() - t0 };
  }
  return { ok: false, why: `拉起后 ${Math.round(waitMs / 1000)}s 内 ${host}:${port} 仍未监听` };
}

// 哪些 git 报错算"网络层失败、值得换条路再试"。
// 2026-12-19 实测漏网：TLS 被中间设备掐断时 git 只报 schannel: server closed abruptly
// (missing close_notify)，一个常见的网络词都不含，于是被当成"非网络失败"直接抛错，
// 代理回退根本没轮到。所以这一类必须显式列进来。
const NET_FAIL = /Could not connect|Connection (was )?reset|Failed to connect|timed out|early EOF|RPC failed|schannel|server closed abruptly|EOF occurred|gnutls|SSL_ERROR|unable to access [^\n]*github/i;

export function isNetworkFailure(res) {
  const text = `${res?.stderr ?? ''}${res?.stdout ?? ''}`;
  return NET_FAIL.test(text);
}
