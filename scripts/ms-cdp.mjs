#!/usr/bin/env node
// 魔搭账号「自动登录」支撑模块：从本机 Edge 的真实登录态里取 Cookie，落盘成脚本可用的 session 文件。
//
// 为什么要这么绕：魔搭的每日 200 魔粒靠「登录」触发，不是点按钮；而 Edge 的 Cookie 现在被
// App-Bound 加密锁死，直接读 Cookies 数据库只能拿到密文。所以走调试口（CDP）让浏览器自己
// 把明文 Cookie 交出来 —— 前提是那个浏览器窗口里账号是登着的（用户手动过滑块一次，之后长期有效）。
//
// 浏览器没开时本模块负责拉起来（带固定调试口 + 独立配置目录），保证定时任务不依赖「用户碰巧开着窗口」。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export const BASE = 'https://modelscope.cn';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];

// 两个号的浏览器互不干扰：各自一个 user-data-dir + 一个调试口
export const BROWSERS = {
  // 2026-11-26：号1 从 9223 挪到 9225 —— 9223 被 /home/user\.workbuddy\kb\trae-cdp-guard.js
  // 占着（它的网关也要 token，且口令与 .cdp-token 不同），导致号1 存档 Cookie 一旦过期就刷不回来。
  // 2026-11-26 晚：号1 配置目录从 D:/edge-main-ud（日常 Edge 的 junction）换成 D:/edge-ms1 独立目录。
  // 原先 junction 方案的死结：日常 Edge 一开就锁住配置目录，单实例转发让调试口永远不开，
  // 号1 Cookie 过期就只能靠「关掉日常 Edge」换一次刷新 —— 不可接受。
  ms1: { port: 9225, userDataDir: 'D:/edge-ms1', note: '号1 专用独立配置' },
  ms2: { port: 9224, userDataDir: 'D:/edge-ms2', note: '号2 专用独立配置' },
  ms3: { port: 9226, userDataDir: 'D:/edge-ms3', note: '号3 专用独立配置' },
};

export async function portAlive(port, timeoutMs = 2000) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch {
    return false;
  }
}

// ---- 配置目录占用者识别（2026-11-25）----
// 背景（历史，号1 已改独立目录；这段识别逻辑对任何「共享配置目录」场景仍有用）：号1 曾用 D:/edge-main-ud，那是指向「日常 Edge 默认配置」的 junction。Edge 的「启动增强」
// 会拉起一个 --no-startup-window 的无窗口后台实例，把默认配置目录锁住；这时再带
// --remote-debugging-port 拉新实例，会被单实例机制转发掉，端口永远不开 —— 签到就报
// 「CDP <port> 未开（fetch failed）」。所以拉起失败后先认人：无窗口后台实例清掉重试，
// 真有日常窗口占着就明说，不硬来。
const EDGE_DEFAULT_UDD = path.join(process.env.LOCALAPPDATA || 'C:/Users/' + (process.env.USERNAME || ''), 'Microsoft', 'Edge', 'User Data');

function normPath(p) {
  const s = String(p || '').replace(/^["']|["']$/g, '').replace(/\\/g, '/');
  try { return fs.realpathSync(s).replace(/\\/g, '/').toLowerCase(); } catch { return s.toLowerCase(); }
}

function psOut(script) {
  try {
    return execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: 8000, windowsHide: true,
    }) || '';
  } catch { return ''; }
}

// 列出 msedge 主进程（--type= 的渲染/GPU 子进程不算），并标出谁占着指定配置目录
export function occupantsOf(userDataDir) {
  const out = psOut(`Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { '{0}|{1}' -f $_.ProcessId, $_.CommandLine }`);
  const want = normPath(userDataDir);
  const wantDefault = normPath(EDGE_DEFAULT_UDD);
  const rows = [];
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf('|');
    if (i <= 0) continue;
    const pid = Number(line.slice(0, i).trim());
    const cmd = line.slice(i + 1).trim();
    if (!pid || !cmd) continue;
    const m = cmd.match(/--user-data-dir=("[^"]+"|\S+)/i);
    const dir = m ? normPath(m[1]) : wantDefault;
    if (dir === want) rows.push({ pid, cmd });
  }
  return rows;
}

function killPid(pid) {
  psOut(`Stop-Process -Id ${Number(pid)} -Force -ErrorAction SilentlyContinue`);
}

// 浏览器没开就拉起来；已经开着直接返回。
// offScreen=true 把窗口挪到屏幕外（不抢注意力）；headless=true 干脆不开窗口（2026-11-26 新增，
// 只读 Cookie 这种活儿不需要真窗口，避免「签完了还弹个网页出来」）。
export async function ensureBrowser(port, { userDataDir, offScreen = false, headless = false, startUrl = BASE + '/magicube/usage', waitMs = 25000 } = {}) {
  if (await portAlive(port)) return { ok: true, started: false, reason: '浏览器已在运行' };
  if (!userDataDir) return { ok: false, started: false, reason: `CDP ${port} 未开且没给配置目录` };
  if (!fs.existsSync(EDGE)) return { ok: false, started: false, reason: `找不到 Edge：${EDGE}` };

  const tryLaunch = async (wait) => {
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      // 2026-12-23：不让临时浏览器关掉后留在后台。Windows Edge 默认开着「继续运行后台应用」，
      // 只发 CDP Browser.close 只关窗口、进程树继续驻留（实测两套 profile 各 8~10 个 renderer，
      // 全机 31 个 msedge 里 18 个是它们），下一轮巡检再连同一端口就「CDP 连接超时」。
      '--disable-background-mode',
      '--disable-features=msEdgeBackgroundMode,msEdgeSidebarV2',
      '--disable-component-extensions-with-background-pages',
      '--window-size=1280,860',
      ...(headless
        ? ['--headless=new', '--disable-gpu', '--mute-audio']
        : (offScreen ? ['--window-position=-32000,-32000'] : [])),
      startUrl,
    ];
    try {
      const child = spawn(EDGE, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
    } catch (e) {
      return `拉起失败：${e.message.slice(0, 60)}`;
    }
    const deadline = Date.now() + wait;
    while (Date.now() < deadline) {
      await sleep(700);
      if (await portAlive(port, 1200)) return null;
    }
    return `端口 ${port} 在 ${Math.round(wait / 1000)}s 内未就绪`;
  };

  let err = await tryLaunch(waitMs);
  if (!err) return { ok: true, started: true, reason: `已拉起（端口 ${port}）` };

  const people = occupantsOf(userDataDir);
  const idle = people.filter((p) => /--no-startup-window/i.test(p.cmd));
  const busy = people.filter((p) => !/--no-startup-window/i.test(p.cmd));
  let note = '';
  if (idle.length) {
    for (const p of idle) killPid(p.pid);
    await sleep(1500);
    note = `已清掉 ${idle.length} 个无窗口后台实例（PID ${idle.map((p) => p.pid).join(',')}）`;
    err = await tryLaunch(Math.min(12000, waitMs));
    if (!err) return { ok: true, started: true, reason: `已拉起（端口 ${port}，${note}）` };
  }
  const tail = busy.length
    ? `；配置目录仍被日常 Edge 窗口占用（PID ${busy.map((p) => p.pid).join(',')}），请关掉它，或让该号改用独立配置目录`
    : '';
  return { ok: false, started: false, reason: `${note || '拉起未成功'}：${err}${tail}` };
}

// 浏览器级 Storage.getCookies：不依赖任何页面，拿到全量明文 Cookie
async function readAllCookies(port) {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(4000) })).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('CDP 连接超时')), 8000);
    ws.addEventListener('open', () => { clearTimeout(t); res(); });
    ws.addEventListener('error', () => { clearTimeout(t); rej(new Error('CDP 连接失败')); });
  });
  const result = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('Storage.getCookies 超时')), 10000);
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id === 1) { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    });
    ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies', params: {} }));
  });
  try { ws.close(); } catch { /* ignore */ }
  return Array.isArray(result?.cookies) ? result.cookies : [];
}

// 关掉由脚本自己拉起的调试口浏览器（Browser.close 走 CDP，比按进程名 kill 干净，不会误伤日常窗口）
/**
 * 按 user-data-dir 精确杀进程（兜底用）。日常 Edge 用的是默认 profile，不会命中这几个专用目录。
 * 为什么不只靠 CDP 的 Browser.close：Windows 版 Edge 在「继续运行后台应用」打开时，
 * Browser.close 常只关掉 target，主进程与 renderer 树仍挂着 —— 下一轮巡检再连同一端口，
 * 老实例占着口但不接受新 WS，就成了「CDP 连接超时」。
 */
export function killByUserDataDirs(dirs) {
  const list = (Array.isArray(dirs) ? dirs : [dirs]).filter(Boolean);
  if (!list.length) return;
  // 2026-12-24 两处修正（实测踩到）：
  // ① 只匹配 `--user-data-dir=<dir>` 会漏掉同一棵树的 crashpad-handler（它的命令行里是
  //    `--database=<dir>\Crashpad`），所以改成「命令行里出现这个目录」+ 限定进程名 msedge；
  // ② 裸 `taskkill` 在本机被裁剪过的 PATH 下找不到（报 CommandNotFound），改成绝对路径
  //    %SystemRoot%\System32\taskkill.exe，不依赖 PATH；
  // ③ 多个目录合成一次 PowerShell 调用（原来每个目录起一个进程，四个号就是四次 ≈0.7s/次）。
  const cond = list.map((d) => "$_.CommandLine -like '*" + d + "*'").join(' -or ');
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | "
    + 'Where-Object { ' + cond + ' } | '
    // 用 taskkill /F /T 而不是 Stop-Process：前者按进程树杀、能把 renderer 一起带走。
    // 实测 Stop-Process 单杀主进程时子进程成孤儿继续挂着（两套 profile 各留 8~10 个 renderer）。
    + 'ForEach-Object { & "$env:SystemRoot\\System32\\taskkill.exe" /F /T /PID $_.ProcessId 2>$null | Out-Null }';
  try {
    execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 25000 });
  } catch { /* fail-open：杀不掉也不该让巡检整体抛错 */ }
}

export function killByUserDataDir(dir) {
  killByUserDataDirs([dir]);
}

export async function closeBrowser(port) {
  const dir = (Object.values(BROWSERS).find((b) => b.port === port) || {}).userDataDir || '';
  try {
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP 连接超时')), 5000);
      ws.addEventListener('open', () => { clearTimeout(t); res(); });
      ws.addEventListener('error', () => { clearTimeout(t); rej(new Error('CDP 连接失败')); });
    });
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
    await sleep(500);
    try { ws.close(); } catch { /* ignore */ }
  } catch { /* 落到下面的兜底 */ }
  // 2026-12-23 兜底：CDP 关不掉就按 profile 目录杀。实测两套临时 profile 各留 15~20 个 renderer
  // 常驻（全机 51 个 msedge 里 37 个是它们），既拖内存又让下一轮巡检连不上口。
  if (!(await portAlive(port, 1200))) return true;
  killByUserDataDir(dir);
  await sleep(800);
  return !(await portAlive(port, 1200));
}

// 把浏览器里的魔搭 Cookie 写进 session 文件（保留原有结构，只换 cookies 与时间戳）
// 2026-11-26：默认 headless=true + 用完即关。刷新 Cookie 只要 Storage.getCookies（浏览器级，
// 不依赖任何页面），完全不需要开一个看得见的窗口，更不需要停在魔搭页面上。
export async function refreshSession(port, sessionPath, { userDataDir, offScreen = false, headless = true, closeWhenStarted = true } = {}) {
  // source 必须跟 port 一起写：只改 port 会让存档出现「port 9225 / source cdp:9223」的自相矛盾（11-26 换口时踩过）
  const out = { at: new Date().toISOString(), port, source: `cdp:${port}`, cookies: [], saved: 0, started: false, reason: '' };
  const ens = await ensureBrowser(port, { userDataDir, offScreen, headless, startUrl: 'about:blank' });
  out.started = ens.started;
  // 本次自己拉起的浏览器，用完就关；用户本来开着的窗口一律不动（out.started=false）
  const finish = async () => {
    if (out.started && closeWhenStarted) {
      const closed = await closeBrowser(port);
      out.reason += closed ? '（临时浏览器已关闭）' : '（临时浏览器关闭失败）';
    }
    return out;
  };
  if (!ens.ok) { out.reason = ens.reason; return out; }
  let all;
  try {
    all = await readAllCookies(port);
  } catch (e) {
    out.reason = `读 Cookie 失败：${e.message.slice(0, 60)}`;
    return finish();
  }
  const mine = all.filter((c) => /(^|\.)modelscope\.(cn|com)$/.test(c.domain));
  if (!mine.length) { out.reason = '浏览器里没有 modelscope 域 Cookie（这个窗口没登录）'; return finish(); }
  // 只留脚本用得到、且不含 httpOnly 敏感派生的最小集合：整份照存，但把过期时间带上便于判断
  out.cookies = mine.map((c) => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    expires: c.expires ?? -1, httpOnly: !!c.httpOnly, secure: !!c.secure, sameSite: c.sameSite || '',
  }));
  out.saved = out.cookies.length;
  const prev = (() => { try { return JSON.parse(fs.readFileSync(sessionPath, 'utf8')); } catch { return {}; } })();
  fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
  fs.writeFileSync(sessionPath, JSON.stringify({ ...prev, ...out, at: out.at }, null, 2));
  out.reason = `已刷新 ${out.saved} 条 Cookie`;
  return finish();
}

// 登录态是否还算数：有 m_session_id 且未过期
export function sessionLooksValid(sessionPath, maxAgeHours = 12) {
  let s;
  try { s = JSON.parse(fs.readFileSync(sessionPath, 'utf8')); } catch { return false; }
  const list = Array.isArray(s?.cookies) ? s.cookies : [];
  const core = list.find((c) => c.name === 'm_session_id');
  if (!core || !core.value) return false;
  const at = Date.parse(s.at || 0);
  if (Number.isFinite(at) && Date.now() - at < maxAgeHours * 3600_000) return true;
  // 超过 12h 也算有效，只是下次巡检会重新从浏览器刷一次
  return true;
}
