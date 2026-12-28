#!/usr/bin/env node
// WorkBuddy 判官档代理池守护（2026-12-14）
//
// 四个号各一个 workbuddy2api 实例（127.0.0.1:8787-8790），这里只负责"让它们活着"：
//   · 每 60s 探一次 /health，不在就按号拉起（带自己的 session 文件，互不串台）；
//   · 起来后先预热一发（实测冷启动 4-10s、热身后 <1.2s，不预热第一条会吃满判官档预算）；
//   · 只在本地跑，不读令牌内容，日志只写状态。
//
// 用法：node scripts/workbuddy-proxy-guard.mjs          常驻守护
//       node scripts/workbuddy-proxy-guard.mjs --once   只跑一轮（体检）
//
// 判据：8787-8790 四个 /health 全绿才算健康；单号挂了只拉单号，不动其他号。

import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = '/srv/\WorkBuddy2API';
const EXE = join(ROOT, 'venv', 'Scripts', 'workbuddy2api.exe');
const SESS_DIR = join(ROOT, 'sessions');
const LOGS_DIR = join(ROOT, 'logs');
const STATE_DIR = '/srv/\qq-bridge\\state';
const LOG_FILE = join(STATE_DIR, 'workbuddy-proxy-guard.log');
const LOCK_FILE = join(STATE_DIR, 'workbuddy-proxy-guard.lock');

// 2026-12-17：收成两个号。老大实际只给了 acc1(8787)、acc3(8789) 两份凭据；
// acc2(8788)/acc4(8790) 是旧四号池的空壳，实测上游 401 —— 留着只会让判官档每轮白跑一次。
// 所以这里改成「账号号 + 端口」成对登记，下标不再等于账号号。
const ACCOUNTS = [
  { idx: 1, port: 8787 },
  { idx: 3, port: 8789 }
];
const INTERVAL_MS = 60 * 1000;
const HEALTH_TIMEOUT_MS = 2500;

function log(line) {
  const t = new Date().toLocaleString('sv-SE');
  try { appendFileSync(LOG_FILE, `[${t}] ${line}\n`); } catch {}
}

async function healthy(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (!r.ok) return false;
    const j = await r.json();
    return j?.status === 'ok' && j?.token_valid !== false;
  } catch {
    return false;
  }
}

/* ── 2026-12-20 根修：先看端口再决定拉不拉 ─────────────────────────────
 * 原判据只有「/health 不通 → startOne」，不看端口是否已经被绑。实测 19 个
 * workbuddy2api.exe + 19 个 python 同时在跑：新实例绑不上端口却活着，19 份
 * 抢 CPU 让 /health 更容易超时，于是越拉越多（雪崩式膨胀）。
 * 现在的规矩：端口在听 → 一律不拉；连续 3 轮不健康才结束旧实例换一个。 */
const REPLACE_AFTER_ROUNDS = 3;

/**
 * 连接出错时算什么状态：只有 ECONNREFUSED 是「确定没人听」，其余（权限、网络栈、地址不可用）都是「不知道」。
 * 抽成纯函数是为了能单测——超时分支在本地端口上没法稳定复现（本地 connect 几乎不会真的超时）。
 * @returns {boolean|null} false=确定空着｜null=状态未知
 */
export function portErrorState(code) {
  return code === 'ECONNREFUSED' ? false : null;
}

/**
 * 端口是否有人在听。三态——2026-12-25 审查建议 6042a52 的处置：
 * 原来超时也 resolve(false)，等于把「不知道」当「端口空着」，于是又去 startOne，
 * 正是 19 份实例互相抢端口那个雪崩的入口（超时往往说明老实例还在、只是忙于 accept）。
 * @returns {Promise<boolean|null>} true=连上了｜false=明确拒绝（ECONNREFUSED，确实没人听）｜null=状态未知
 */
export function portInUse(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; sock.destroy(); resolve(v); };
    sock.setTimeout(timeoutMs, () => done(null));
    sock.once('connect', () => done(true));
    sock.once('error', (e) => done(portErrorState(e?.code)));
  });
}

function portOwnerPid(port) {
  try {
    // 2026-12-20：裸 `netstat` 靠 PATH，换台机器/换 PATH 就 ENOENT（check-all 的裸命令体检抓到的）。
    // 走 SystemRoot 绝对路径，任何 PowerShell/cmd 环境都一样能跑。
    const netstat = process.env.SystemRoot
      ? `${process.env.SystemRoot}\\System32\\netstat.exe`
      : 'netstat.exe';
    const out = execFileSync(netstat, ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    for (const raw of out.split('\n')) {
      const m = /:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/.exec(raw.trim());
      if (m && Number(m[1]) === port) return Number(m[2]);
    }
  } catch { /* 通道失灵 → 返回 0，本轮只记录不换实例 */ }
  return 0;
}

async function warmup(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash',
        messages: [{ role: 'user', content: '只回 OK' }],
        max_tokens: 8,
        temperature: 0
      })
    });
    return r.ok;
  } catch {
    return false;
  }
}

// 只在 session 文件缺失时补导出：从 BuddySwitch 的 accounts.json 转一份（读在本机，不落日志）。
// 已存在的 session 不覆盖 —— workbuddy2api 自己会 refresh 并回写，覆盖反而打断它。
function exportSessionsIfMissing() {
  const accFile = join(process.env.USERPROFILE || '/home/user', '.buddy-switch', 'accounts.json');
  if (!existsSync(accFile)) return;
  const missing = ACCOUNTS.filter((a) => !existsSync(join(SESS_DIR, `acc${a.idx}.json`)));
  if (!missing.length) return;
  let arr;
  try { arr = JSON.parse(readFileSync(accFile, 'utf8')); } catch { return; }
  if (!Array.isArray(arr) || !arr.length) return;
  arr.sort((a, b) => Number(a.createdAt) - Number(b.createdAt));
  mkdirSync(SESS_DIR, { recursive: true });
  for (const acc of ACCOUNTS) {
    if (existsSync(join(SESS_DIR, `acc${acc.idx}.json`))) continue;
    const a = arr[acc.idx - 1];
    if (!a) continue;
    const raw = a?.auth_raw || {};
    if (!raw.accessToken) continue;
    const createdAt = Number(a.createdAt) || Date.now();
    const sess = {
      auth: {
        accessToken: raw.accessToken,
        refreshToken: raw.refreshToken,
        domain: raw.domain,
        scope: raw.scope,
        tokenType: raw.tokenType,
        expiresAt: createdAt + Number(raw.expiresIn || 0) * 1000,
        refreshExpiresAt: createdAt + Number(raw.refreshExpiresIn || 0) * 1000
      },
      account: {}
    };
    writeFileSync(join(SESS_DIR, `acc${acc.idx}.json`), JSON.stringify(sess, null, 2), 'utf8');
    log(`session 缺失，已从 BuddySwitch accounts.json 补导出 acc${acc.idx}`);
  }
}

function startOne(idx, port) {  const session = join(SESS_DIR, `acc${idx}.json`);
  if (!existsSync(session)) {
    log(`acc${idx} 缺 session 文件，跳过（先从 BuddySwitch accounts.json 重新导出）`);
    return null;
  }
  if (!existsSync(EXE)) {
    log(`找不到 workbuddy2api.exe: ${EXE}`);
    return null;
  }
  mkdirSync(LOGS_DIR, { recursive: true });
  const child = spawn(EXE, [
    '--port', String(port),
    '--session-file', session,
    '--log-file', join(LOGS_DIR, `wb-${idx}.jsonl`)
  ], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();
  log(`acc${idx} 未就绪 → 已拉起 pid ${child.pid || '?'}（端口 ${port}）`);
  return child;
}

const pendingWarm = new Set();
const badRounds = new Map();
const startFails = new Map();
const quietUntil = new Map();
const noiseAt = new Map();
function logNoise(key, line) {
  const now = Date.now();
  if (now - (Number(noiseAt.get(key)) || 0) < 10 * 60_000) return;
  noiseAt.set(key, now);
  log(line);
}

async function tick(round) {
  exportSessionsIfMissing();
  for (const { idx, port } of ACCOUNTS) {
    if (await healthy(port)) {
      badRounds.delete(idx);
      if (pendingWarm.has(idx)) {
        const ok = await warmup(port);
        log(`acc${idx}（${port}）已就绪，预热${ok ? '成功' : '失败（不影响判官，只是首条会慢）'}`);
        pendingWarm.delete(idx);
      }
      continue;
    }
    // 端口已在听 → 不拉新的；连续不健康才换掉旧实例（换一个，不是堆一串）
    const portState = await portInUse(port);
    if (portState === null) {
      // 探测超时/未知：既不拉新（很可能老实例还占着），也不杀（没有 owner 证据）。下一轮再看。
      logNoise(`unknown${idx}`, `acc${idx}（${port}）端口探测超时/状态未知 → 本轮跳过，不拉新实例`);
      continue;
    }
    if (portState) {
      const n = (Number(badRounds.get(idx)) || 0) + 1;
      badRounds.set(idx, n);
      let owner = portOwnerPid(port);
      if (!owner) { await new Promise((r) => setTimeout(r, 300)); owner = portOwnerPid(port); }
      logNoise(idx, `acc${idx}（${port}）端口在听但 /health 未过（第 ${n} 轮，owner=${owner || '?'}）→ 不重复拉起`);
      if (n >= REPLACE_AFTER_ROUNDS && !owner) {
        // 拿不到 owner 就绝不盲杀；退一格下轮再试，避免计数一直涨着不做决定
        badRounds.set(idx, REPLACE_AFTER_ROUNDS - 1);
        logNoise(`noowner${idx}`, `acc${idx}（${port}）连续 ${n} 轮不健康但拿不到 owner pid → 本轮不替换，下轮再试`);
      }
      if (n >= REPLACE_AFTER_ROUNDS && owner) {
        log(`acc${idx}（${port}）连续 ${n} 轮不健康 → 结束旧实例 pid ${owner}，换一个再试`);
        try { process.kill(owner); } catch (e) { log(`结束 pid ${owner} 失败：${e?.message ?? e}`); }
        await new Promise((r) => setTimeout(r, 1500));
        badRounds.delete(idx);
        const child = startOne(idx, port);
        if (child) {
          pendingWarm.add(idx);
          await new Promise((r) => setTimeout(r, 8000));
          if (await healthy(port)) {
            const ok = await warmup(port);
            log(`acc${idx}（${port}）已就绪，预热${ok ? '成功' : '失败（不影响判官，只是首条会慢）'}`);
            pendingWarm.delete(idx);
          }
        }
      }
      continue;
    }
    badRounds.delete(idx);
    // 起不来也要有上限（supervisord startretries / systemd StartLimitBurst 的口径）：
    // 连续 5 次拉起都站不住 → 静默 15 分钟，别再 60 秒一次地打日志和开进程。
    const f = Number(startFails.get(idx)) || 0;
    if (f >= 5 && Date.now() < (Number(quietUntil.get(idx)) || 0)) {
      logNoise(`quiet${idx}`, `acc${idx}（${port}）连续 ${f} 次起不来 → 静默中，${Math.round(((Number(quietUntil.get(idx)) || 0) - Date.now()) / 60000)} 分钟后重试`);
      continue;
    }
    const child = startOne(idx, port);
    if (!child) continue;
    pendingWarm.add(idx);
    // 给冷启动留时间；6s 没起来不算失败，下一轮继续看，健康后补预热
    await new Promise((r) => setTimeout(r, 8000));
    if (await healthy(port)) {
      startFails.delete(idx); quietUntil.delete(idx);
      const ok = await warmup(port);
      log(`acc${idx}（${port}）已就绪，预热${ok ? '成功' : '失败（不影响判官，只是首条会慢）'}`);
      pendingWarm.delete(idx);
    } else {
      startFails.set(idx, f + 1);
      if (f + 1 >= 5) quietUntil.set(idx, Date.now() + 15 * 60_000);
      log(`acc${idx}（${port}）拉起后 8s 仍不健康（连续 ${f + 1} 次），下一轮重试`);
    }
  }
  if (round === 0) log('首轮巡检完成');
}

function acquireLock() {
  try {
    const old = Number(readFileSync(LOCK_FILE, 'utf8').trim());
    if (old && old !== process.pid) {
      process.kill(old, 0); // 仍活着 → 抛错
      return false;
    }
  } catch {}
  try { mkdirSync(STATE_DIR, { recursive: true }); } catch {}
  writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  return true;
}

function releaseLock() {
  try {
    const cur = Number(readFileSync(LOCK_FILE, 'utf8').trim());
    if (cur === process.pid) unlinkSync(LOCK_FILE);
  } catch {}
}

const once = process.argv.includes('--once');

// 2026-12-25：加 ESM 入口守卫。原来这里直接跑主循环，谁 import 这个文件都会启动守护
// （tests 因此跑不出用例：一 import 就先抢锁，抢不到就 process.exit(0)，node:test 连测试都没注册上）。
// 要从这里取函数做单测的，只 import 就好，不会起进程。
const isMain = (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  if (!once && !acquireLock()) {
    log('已有守护在跑，本实例退出');
    process.exit(0);
  }

  let stopped = false;
  const stop = () => { stopped = true; if (!once) releaseLock(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  (async () => {
    let round = 0;
    do {
      try { await tick(round); } catch (e) { log('巡检异常：' + (e?.message ?? e)); }
      round += 1;
      if (once) break;
      const until = Date.now() + INTERVAL_MS;
      while (!stopped && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
    } while (!stopped);
    if (!once) releaseLock();
  })();
}
